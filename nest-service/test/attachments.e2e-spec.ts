import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PlatformConfig } from '../src/common/platform-config';
import { InboundService } from '../src/modules/channels/inbound.service';
import { startFakeProvider } from './fake-provider';
import { ABC, adminDb, api, cleanUp, login, startApp } from './helpers';

// Part H (2): attachments — agents send files, customers' files are kept, links are signed
describe('Attachments', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;
  let inboxId: string;
  let ticketId: string;
  const http = () => request(app.getHttpServer());
  const PNG = Buffer.from('89504e470d0a1a0a-e2e-picture', 'utf8');
  // The signed link → its path on this test server (links use PUBLIC_URL)
  const pathOf = (url: string) => new URL(url).pathname;
  const upload = (file: { bytes: Buffer; name: string; type: string }, fields: Record<string, string>) => {
    let req = http().post(`/tickets/${ticketId}/messages/file`).set('authorization', `Bearer ${alex}`).set('x-tenant-id', ABC);
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    return req.attach('file', file.bytes, { filename: file.name, contentType: file.type });
  };
  const messages = async () => (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body as any[];

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    inboxId = (await api(app, alex).post('/inboxes', { name: 'E2E WA Files', channel_type: 'whatsapp' }).expect(201)).body.id;
    await api(app, alex).post(`/inboxes/${inboxId}/connect`, { credentials: { phone_number_id: 'e2e-files-phone', access_token: 'good-token' } }).expect(200);
    ticketId = ((await app.get(InboundService).receive({ inboxId, tenantId: ABC }, { sourceId: '923004445566', name: 'E2E File Customer', text: 'E2E send me the photo' })) as any).ticket.id;
  });
  afterAll(async () => {
    const db = await adminDb();
    await db.query(`DELETE FROM platform_settings WHERE key = 'MAXIMUM_FILE_UPLOAD_SIZE'`);
    await db.end();
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('an agent sends a photo: WhatsApp gets it by link (text as caption); the link opens the file', async () => {
    const sent = (await upload({ bytes: PNG, name: 'dress.png', type: 'image/png' }, { kind: 'outgoing', content: 'Here is the photo' }).expect(201)).body;
    expect(sent.delivery_status).toBe('sent');

    const call = fake.calls.filter((c) => c.path === '/graph/e2e-files-phone/messages').pop()!;
    expect(call.body).toMatchObject({ type: 'image', image: { caption: 'Here is the photo' } });
    const link: string = call.body.image.link;
    expect(link).toMatch(/^https:\/\/e2e\.omnidesk\.test\/files\//);

    const file = await http().get(pathOf(link)).buffer(true).expect(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['content-disposition']).toContain('inline');
    expect(Buffer.from(file.body).equals(PNG)).toBe(true);

    const message = (await messages()).find((m) => m.id === sent.id);
    expect(message.message_attachments).toEqual([expect.objectContaining({ file_name: 'dress.png', content_type: 'image/png', size_bytes: PNG.length, url: expect.any(String) })]);
  });

  it('a note with an HTML file: kept, downloaded (never opened in the browser); a changed link fails', async () => {
    const note = (await upload({ bytes: Buffer.from('<script>alert(1)</script>'), name: 'page.html', type: 'text/html' }, { kind: 'note' }).expect(201)).body;
    const url = (await messages()).find((m) => m.id === note.id).message_attachments[0].url;
    const file = await http().get(pathOf(url)).expect(200);
    expect(file.headers['content-disposition']).toMatch(/^attachment/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');

    await http().get(pathOf(url).slice(0, -2) + 'xx').expect(404);
    await upload({ bytes: PNG, name: 'x.png', type: 'image/png' }, { kind: 'shout' }).expect(400);
    await http().post(`/tickets/${ticketId}/messages/file`).set('authorization', `Bearer ${alex}`).set('x-tenant-id', ABC).field('kind', 'note').expect(400); // no file
  });

  it('the size limit comes from Super Admin → Settings', async () => {
    const db = await adminDb();
    await db.query(`INSERT INTO platform_settings (key, value) VALUES ('MAXIMUM_FILE_UPLOAD_SIZE', '1') ON CONFLICT (key) DO UPDATE SET value = '1'`);
    await db.end();
    app.get(PlatformConfig).clear();
    const big = Buffer.alloc(1.5 * 1024 * 1024, 1);
    const refused = await upload({ bytes: big, name: 'big.bin', type: 'application/octet-stream' }, { kind: 'note' }).expect(400);
    expect(refused.body.message).toBe('Files can be up to 1 MB');
  });

  it("a customer's WhatsApp photo and an email's PDF are kept as OmniDesk files", async () => {
    const inbound = app.get(InboundService);
    const { message } = (await inbound.receive({ inboxId, tenantId: ABC }, { sourceId: '923004445566', text: '[image]', attachments: [{ type: 'image', url: 'whatsapp-media:e2e-media-77' }] })) as any;

    let kept: any[] = [];
    for (let i = 0; i < 40 && !kept.length; i++) {
      await new Promise((r) => setTimeout(r, 250)); // the download runs after the webhook was answered
      kept = (await messages()).find((m) => m.id === message.id).message_attachments;
    }
    expect(kept).toEqual([expect.objectContaining({ content_type: 'image/jpeg' })]);
    const photo = await http().get(pathOf(kept[0].url)).buffer(true).expect(200);
    expect(Buffer.from(photo.body).toString()).toBe('E2E-IMAGE-BYTES-e2e-media-77');
    expect(fake.calls.find((c) => c.path === '/graph/e2e-media-77')!.headers.authorization).toBe('Bearer good-token');

    // Email: the bytes come with the email
    const { message: email } = (await inbound.receive(
      { inboxId, tenantId: ABC },
      { sourceId: '923004445566', text: 'E2E invoice attached', attachments: [{ type: 'application/pdf', name: 'invoice.pdf', content: Buffer.from('%PDF-e2e') }] },
    )) as any;
    let pdf: any[] = [];
    for (let i = 0; i < 40 && !pdf.length; i++) {
      await new Promise((r) => setTimeout(r, 250));
      pdf = (await messages()).find((m) => m.id === email.id).message_attachments;
    }
    expect(pdf[0]).toMatchObject({ file_name: 'invoice.pdf', content_type: 'application/pdf', size_bytes: 8 });
    // The bytes are files, not JSON inside the message
    expect(JSON.stringify((await messages()).find((m) => m.id === email.id).content_attributes)).not.toContain('PDF-e2e');
  });
});
