import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PlatformConfig } from '../src/common/platform-config';
import { decryptSecrets } from '../src/common/security';
import { env } from '../src/config/env';
import { EmailSignInService } from '../src/modules/channels/email-sign-in.service';
import { startFakeProvider } from './fake-provider';
import { ABC, adminDb, api, cleanUp, login, startApp } from './helpers';

// Part H (3): Gmail / Outlook inboxes — "Sign in with Google / Microsoft" instead of a mailbox password
describe('Email sign-in (Gmail / Outlook)', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;
  let inboxId: string;
  const KEYS = ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'AZURE_APP_ID', 'AZURE_APP_SECRET'];
  let savedKeys: { key: string; value: string | null; secret_encrypted: Buffer | null; updated_by: string | null }[] = [];

  const settingsRow = async () => {
    const db = await adminDb();
    const row = (await db.query(`SELECT * FROM inbox_email_settings WHERE inbox_id = $1`, [inboxId])).rows[0];
    await db.end();
    return row;
  };
  // Step 1 → the provider's page; returns the "state" we must send back
  const startSignIn = async (provider: string) => {
    const { url } = (await api(app, alex).post(`/inboxes/${inboxId}/email-sign-in/${provider}`, {}).expect(201)).body;
    return { url: new URL(url), state: new URL(url).searchParams.get('state')! };
  };
  const comeBack = (query: Record<string, string>) => request(app.getHttpServer()).get(`/oauth/email/callback?${new URLSearchParams(query)}`).expect(302);

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    // Keep any real keys a Super Admin saved; they are put back at the end
    const db = await adminDb();
    savedKeys = (await db.query(`SELECT key, value::text AS value, secret_encrypted, updated_by FROM platform_settings WHERE key = ANY($1)`, [KEYS])).rows;
    await db.query(`DELETE FROM platform_settings WHERE key = ANY($1)`, [KEYS]);
    await db.end();
    app.get(PlatformConfig).clear();
    inboxId = (await api(app, alex).post('/inboxes', { name: 'E2E Gmail', channel_type: 'email' }).expect(201)).body.id;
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

  it('without Google keys from the Super Admin: a clear message', async () => {
    const answer = await api(app, alex).post(`/inboxes/${inboxId}/email-sign-in/google`, {}).expect(400);
    expect(answer.body.message).toContain('Super Admin → Settings → Google');
    await api(app, alex).post(`/inboxes/${inboxId}/email-sign-in/yahoo`, {}).expect(400);
  });

  it('Google: sign-in page → back with a code → IMAP + SMTP set up for Gmail, the refresh token kept encrypted', async () => {
    await api(app, alex).put('/super-admin/settings/google', { values: { GOOGLE_OAUTH_CLIENT_ID: 'e2e-client-id', GOOGLE_OAUTH_CLIENT_SECRET: 'e2e-client-secret' } }).expect(200);

    const { url, state } = await startSignIn('google');
    expect(url.origin + url.pathname).toBe(`${process.env.GOOGLE_AUTH_URL}`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'e2e-client-id',
      redirect_uri: 'https://e2e.omnidesk.test/oauth/email/callback',
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
    });
    expect(url.searchParams.get('scope')).toContain('https://mail.google.com/');

    const back = await comeBack({ code: 'e2e-good-code', state });
    expect(back.headers.location).toBe(`${env.appUrl}/settings/inboxes/${inboxId}?tab=configuration&signed_in=e2e-shop%40gmail.com`);

    const tokenCall = fake.calls.filter((c) => c.path === '/google/token').pop()!;
    expect(tokenCall.body).toMatchObject({ grant_type: 'authorization_code', code: 'e2e-good-code', client_secret: 'e2e-client-secret' });

    const row = await settingsRow();
    expect(row).toMatchObject({
      email_address: 'e2e-shop@gmail.com',
      provider: 'google',
      imap_enabled: true,
      imap_address: 'imap.gmail.com',
      imap_login: 'e2e-shop@gmail.com',
      smtp_enabled: true,
      smtp_address: 'smtp.gmail.com',
      smtp_port: 465,
      imap_password_encrypted: null,
      smtp_password_encrypted: null,
    });
    expect(decryptSecrets(row.oauth_token_encrypted)).toEqual({ refresh_token: 'google-refresh-1' });
    const inbox = (await api(app, alex).get(`/inboxes/${inboxId}`).expect(200)).body;
    expect(inbox.connection_status).toBe('connected');
    expect(inbox.config).toMatchObject({ email: 'e2e-shop@gmail.com', provider: 'google' }); // the screen shows "Connected with Google"
    // The settings page never gets the token
    const shown = (await api(app, alex).get(`/inboxes/${inboxId}/email-settings`).expect(200)).body;
    expect(shown.provider).toBe('google');
    expect(shown).not.toHaveProperty('oauth_token_encrypted');
  });

  it('IMAP / SMTP get a fresh access token from the refresh token, then reuse it', async () => {
    const signIn = app.get(EmailSignInService);
    const row = await settingsRow();
    // The one from sign-in is still fresh
    expect(await signIn.accessToken(ABC, row)).toBe('google-access-1');

    // A new server (empty memory) → asks Google with the refresh token
    (signIn as any).tokens.clear();
    const before = fake.calls.length;
    expect(await signIn.accessToken(ABC, row)).toBe('google-access-2');
    expect(fake.calls.slice(before).find((c) => c.path === '/google/token')!.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'google-refresh-1' });
    expect(await signIn.accessToken(ABC, row)).toBe('google-access-2');
    expect(fake.calls.slice(before).filter((c) => c.path === '/google/token')).toHaveLength(1);
  });

  it('a wrong code, a changed state, or "Deny" → back to the inbox page with the reason', async () => {
    const { state } = await startSignIn('google');
    const badCode = new URL((await comeBack({ code: 'wrong-code', state })).headers.location);
    expect(badCode.pathname).toBe(`/settings/inboxes/${inboxId}`);
    expect(badCode.searchParams.get('sign_in_error')).toBe('Google said: The code has expired');

    const changed = await comeBack({ code: 'e2e-good-code', state: state.slice(0, -3) + 'abc' });
    expect(new URL(changed.headers.location).searchParams.get('sign_in_error')).toContain('too old or was changed');

    const denied = await comeBack({ error: 'access_denied', state });
    expect(new URL(denied.headers.location).searchParams.get('sign_in_error')).toBe('Access was not allowed');
    expect((await settingsRow()).provider).toBe('google'); // nothing changed
  });

  it('Microsoft: the address from preferred_username; a new refresh token is kept', async () => {
    await api(app, alex).put('/super-admin/settings/microsoft', { values: { AZURE_APP_ID: 'e2e-azure-app', AZURE_APP_SECRET: 'e2e-client-secret' } }).expect(200);
    const { url, state } = await startSignIn('microsoft');
    expect(url.pathname).toBe('/microsoft/authorize');
    expect(url.searchParams.get('scope')).toContain('offline_access');
    await comeBack({ code: 'e2e-good-code', state });

    let row = await settingsRow();
    expect(row).toMatchObject({ provider: 'microsoft', email_address: 'e2e-shop@outlook.com', imap_address: 'outlook.office365.com', smtp_address: 'smtp.office365.com', smtp_port: 587 });

    const signIn = app.get(EmailSignInService);
    (signIn as any).tokens.clear();
    expect(await signIn.accessToken(ABC, row)).toBe('microsoft-access-2');
    row = await settingsRow();
    expect(decryptSecrets(row.oauth_token_encrypted)).toEqual({ refresh_token: 'microsoft-refresh-2' });
  });
});
