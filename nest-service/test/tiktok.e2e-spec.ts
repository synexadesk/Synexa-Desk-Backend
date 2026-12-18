import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PlatformConfig } from '../src/common/platform-config';
import { decryptSecrets, encryptSecrets, hmac } from '../src/common/security';
import { env } from '../src/config/env';
import { startFakeProvider } from './fake-provider';
import { adminDb, api, cleanUp, login, startApp } from './helpers';

// TikTok direct messages: "Sign in with TikTok", signed webhooks, replies (text + picture), read receipts, token renewal
describe('TikTok channel', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;
  let inboxId: string;
  let ticketId: string;
  const BUSINESS = 'e2e-tt-business';
  const CHAT = 'e2e-tt-conversation-1';
  const KEYS = ['TIKTOK_APP_ID', 'TIKTOK_APP_SECRET', 'TIKTOK_API_VERSION'];
  let savedKeys: { key: string; value: string | null; secret_encrypted: Buffer | null; updated_by: string | null }[] = [];
  const http = () => request(app.getHttpServer());

  // TikTok's signature: t=<seconds>,s=<HMAC-SHA256(app secret, "<t>.<body>")>
  const signature = (body: string, at = Math.floor(Date.now() / 1000)) => `t=${at},s=${hmac('sha256', 'e2e-tiktok-secret', `${at}.${body}`, 'hex')}`;
  const webhook = (event: string, content: object, sign: (body: string) => string = signature) => {
    const body = JSON.stringify({ event, user_openid: BUSINESS, content: JSON.stringify(content) });
    return http().post('/webhooks/tiktok').set('content-type', 'application/json').set('tiktok-signature', sign(body)).send(body);
  };
  const customerMessage = (id: string, extra: object) =>
    webhook('im_receive_msg', { conversation_id: CHAT, message_id: id, timestamp: Date.now(), from: 'e2e_fan', from_user: { id: 'e2e-fan-id' }, to: 'e2e_shop', to_user: { id: BUSINESS }, ...extra });
  const messages = async () => (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body as any[];
  const savedSecrets = async () => {
    const db = await adminDb();
    const row = (await db.query(`SELECT secrets_encrypted FROM inboxes WHERE id = $1`, [inboxId])).rows[0];
    await db.end();
    return decryptSecrets<Record<string, string>>(row.secrets_encrypted);
  };

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    const db = await adminDb();
    savedKeys = (await db.query(`SELECT key, value::text AS value, secret_encrypted, updated_by FROM platform_settings WHERE key = ANY($1)`, [KEYS])).rows;
    await db.query(`DELETE FROM platform_settings WHERE key = ANY($1)`, [KEYS]);
    await db.end();
    app.get(PlatformConfig).clear();
    inboxId = (await api(app, alex).post('/inboxes', { name: 'E2E TikTok', channel_type: 'tiktok' }).expect(201)).body.id;
  });
  afterAll(async () => {
    const db = await adminDb();
    await db.query(`DELETE FROM platform_settings WHERE key = ANY($1)`, [KEYS]);
    for (const row of savedKeys) {
      await db.query(`INSERT INTO platform_settings (key, value, secret_encrypted, updated_by) VALUES ($1, $2::jsonb, $3, $4)`, [row.key, row.value, row.secret_encrypted, row.updated_by]);
    }
    await db.end();
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('without the TikTok app keys: a clear message; typing keys is not how TikTok connects', async () => {
    const answer = await api(app, alex).post(`/inboxes/${inboxId}/tiktok-sign-in`, {}).expect(400);
    expect(answer.body.message).toContain('Super Admin → Settings → TikTok');
    const typed = await api(app, alex).post(`/inboxes/${inboxId}/connect`, { credentials: { token: 'x' } }).expect(400);
    expect(typed.body.message).toContain('Sign in with TikTok');
  });

  it('Sign in with TikTok: TikTok page → back with a code → connected, tokens kept encrypted, webhook set', async () => {
    await api(app, alex).put('/super-admin/settings/tiktok', { values: { TIKTOK_APP_ID: 'e2e-tiktok-app', TIKTOK_APP_SECRET: 'e2e-tiktok-secret' } }).expect(200);

    const url = new URL((await api(app, alex).post(`/inboxes/${inboxId}/tiktok-sign-in`, {}).expect(201)).body.url);
    expect(url.origin + url.pathname).toBe(env.tiktokAuthUrl);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_key: 'e2e-tiktok-app', response_type: 'code', redirect_uri: 'https://e2e.omnidesk.test/oauth/tiktok/callback' });
    expect(url.searchParams.get('scope')).toContain('message.list.send');
    const state = url.searchParams.get('state')!;

    // Not everything allowed → back with the reason, nothing saved
    const partly = await http().get(`/oauth/tiktok/callback?code=e2e-tiktok-code-few-scopes&state=${state}`).expect(302);
    expect(new URL(partly.headers.location).searchParams.get('sign_in_error')).toContain('missing: user.info.username');

    const back = await http().get(`/oauth/tiktok/callback?code=e2e-tiktok-code&state=${state}`).expect(302);
    expect(back.headers.location).toBe(`${env.appUrl}/settings/inboxes/${inboxId}?tab=configuration&signed_in=%40e2e_shop`);

    const inbox = (await api(app, alex).get(`/inboxes/${inboxId}`).expect(200)).body;
    expect(inbox).toMatchObject({ channel_key: BUSINESS, connection_status: 'connected', config: { username: 'e2e_shop', display_name: 'E2E TikTok Shop' } });
    expect(inbox).not.toHaveProperty('secrets_encrypted');
    expect(await savedSecrets()).toMatchObject({ access_token: 'tt-access-1', refresh_token: 'tt-refresh-1' });
    expect(fake.calls.find((c) => c.path === '/tiktok/v1.3/business/webhook/update/')!.body).toMatchObject({
      app_id: 'e2e-tiktok-app',
      event_type: 'DIRECT_MESSAGE',
      callback_url: 'https://e2e.omnidesk.test/webhooks/tiktok',
    });
  });

  it('a customer message (signed by TikTok) becomes a ticket, once; a wrong or old signature is refused', async () => {
    await customerMessage('e2e-tt-in-1', { type: 'text', text: { body: 'E2E TikTok: is this hoodie in stock?' } }, ).expect(200);
    await customerMessage('e2e-tt-in-1', { type: 'text', text: { body: 'E2E TikTok: is this hoodie in stock?' } }).expect(200); // TikTok sends it again
    const tickets = (await api(app, alex).get(`/tickets?inbox_id=${inboxId}`).expect(200)).body.data;
    expect(tickets).toHaveLength(1);
    ticketId = tickets[0].id;
    expect(tickets[0].subject).toBe('E2E TikTok: is this hoodie in stock?');
    expect((await messages()).filter((m) => m.kind === 'incoming')).toHaveLength(1);
    expect((await api(app, alex).get(`/tickets/${ticketId}`).expect(200)).body.contacts.name).toBe('@e2e_fan');

    await webhook('im_receive_msg', { conversation_id: CHAT }, () => 't=1,s=wrong').expect(401);
    const old = Math.floor(Date.now() / 1000) - 10 * 60;
    await webhook('im_receive_msg', { conversation_id: CHAT }, (body) => signature(body, old)).expect(401);
  });

  it("a customer's picture is downloaded from TikTok and kept", async () => {
    await customerMessage('e2e-tt-in-2', { type: 'image', image: { media_id: 'e2e-tt-media-9' } }).expect(200);
    let files: any[] = [];
    for (let i = 0; i < 40 && !files.length; i++) {
      await new Promise((r) => setTimeout(r, 250)); // downloaded after TikTok got its answer
      files = (await messages()).find((m) => m.external_id === 'e2e-tt-in-2')?.message_attachments ?? [];
    }
    expect(files).toEqual([expect.objectContaining({ content_type: 'image/jpeg' })]);
    const picture = await http().get(new URL(files[0].url).pathname).buffer(true).expect(200);
    expect(Buffer.from(picture.body).toString()).toBe('E2E-TIKTOK-PICTURE-e2e-tt-media-9');
  });

  it('agent replies go to TikTok (text, and a picture uploaded first); "read" marks them read', async () => {
    const reply = (await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'Yes, all sizes!' }).expect(201)).body;
    expect(reply.delivery_status).toBe('sent');
    const sent = fake.calls.filter((c) => c.path === '/tiktok/v1.3/business/message/send/').pop()!;
    expect(sent.headers['access-token']).toBe('tt-access-1');
    expect(sent.body).toEqual({ business_id: BUSINESS, recipient_type: 'CONVERSATION', recipient: CHAT, message_type: 'TEXT', text: { body: 'Yes, all sizes!' } });

    const withPicture = await http()
      .post(`/tickets/${ticketId}/messages/file`)
      .set('authorization', `Bearer ${alex}`)
      .set('x-tenant-id', '11111111-1111-1111-1111-111111111111')
      .field('kind', 'outgoing')
      .attach('file', Buffer.from('e2e-hoodie-picture'), { filename: 'hoodie.png', contentType: 'image/png' })
      .expect(201);
    expect(withPicture.body.delivery_status).toBe('sent');
    expect(fake.calls.some((c) => c.path === '/tiktok/v1.3/business/message/media/upload/')).toBe(true);
    expect(fake.calls.filter((c) => c.path === '/tiktok/v1.3/business/message/send/').pop()!.body).toMatchObject({ message_type: 'IMAGE', image: { media_id: expect.stringMatching(/^tt_media_/) } });

    await webhook('im_mark_read_msg', { conversation_id: CHAT, from_user: { id: 'e2e-fan-id' }, read: { last_read_timestamp: Date.now() + 1000 } }).expect(200);
    const replies = (await messages()).filter((m) => m.kind === 'outgoing');
    expect(replies.map((m) => m.delivery_status)).toEqual(['read', 'read']);
  });

  it('an expired access token is renewed before sending, and the new tokens are saved', async () => {
    const expired = { ...(await savedSecrets()), expires_at: String(Date.now() - 1000) };
    const db = await adminDb();
    await db.query(`UPDATE inboxes SET secrets_encrypted = $1 WHERE id = $2`, [encryptSecrets(expired), inboxId]);
    await db.end();

    const reply = (await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'Shipping today' }).expect(201)).body;
    expect(reply.delivery_status).toBe('sent');
    expect(fake.calls.find((c) => c.path === '/tiktok/v1.3/tt_user/oauth2/refresh_token/')!.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'tt-refresh-1' });
    expect(fake.calls.filter((c) => c.path === '/tiktok/v1.3/business/message/send/').pop()!.headers['access-token']).toBe('tt-access-2');
    expect(await savedSecrets()).toMatchObject({ access_token: 'tt-access-2', refresh_token: 'tt-refresh-2' });
  });
});
