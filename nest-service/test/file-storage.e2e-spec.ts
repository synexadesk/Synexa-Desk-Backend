import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { FileStorage, readStoredFile } from '../src/common/file-storage';
import { env } from '../src/config/env';
import { api, cleanUp, login, startApp } from './helpers';

// A pretend Supabase Storage: remembers the buckets and the files (binary safe) and checks the service key
async function startFakeSupabaseStorage() {
  const buckets: any[] = [];
  const objects = new Map<string, Buffer>();
  let lastHeaders: http.IncomingHttpHeaders = {};
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const path = decodeURIComponent((req.url ?? '').split('?')[0]);
      const answer = (status: number, data: object | Buffer, type = 'application/json') => {
        res.writeHead(status, { 'content-type': type });
        res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
      };
      lastHeaders = req.headers;
      const keyOk = req.headers.authorization === 'Bearer e2e-service-key' || req.headers.apikey === 'sb_secret_e2e';
      if (!keyOk) return answer(401, { message: 'Invalid key' });
      if (path === '/storage/v1/bucket' && req.method === 'POST') {
        const bucket = JSON.parse(body.toString());
        if (buckets.some((b) => b.id === bucket.id)) return answer(409, { message: 'The resource already exists' });
        buckets.push(bucket);
        return answer(200, { name: bucket.name });
      }
      if (path.startsWith('/storage/v1/object/')) {
        const key = path.replace('/storage/v1/object/', '');
        if (req.method === 'POST') return objects.has(key) ? answer(409, { message: 'exists' }) : (objects.set(key, body), answer(200, { Key: key }));
        if (req.method === 'GET') return objects.has(key) ? answer(200, objects.get(key)!, 'application/octet-stream') : answer(404, { message: 'Object not found' });
      }
      answer(404, { message: 'no route' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, buckets, objects, lastHeaders: () => lastHeaders, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Attachments in Supabase Storage (a private bucket) instead of the server's disk
describe('File storage in Supabase', () => {
  let app: INestApplication;
  let alex: string;
  let fake: Awaited<ReturnType<typeof startFakeSupabaseStorage>>;
  const saved = { url: env.supabaseUrl, key: env.supabaseServiceKey };
  const http_ = () => request(app.getHttpServer());

  beforeAll(async () => {
    fake = await startFakeSupabaseStorage();
    env.supabaseUrl = fake.url;
    env.supabaseServiceKey = 'e2e-service-key';
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });
  afterAll(async () => {
    env.supabaseUrl = saved.url;
    env.supabaseServiceKey = saved.key;
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('saves into a private bucket (made once) and reads the same bytes back', async () => {
    const storage = app.get(FileStorage);
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]); // not text: must survive unchanged
    const key = await storage.save('11111111-1111-1111-1111-111111111111', 'E2E photo (1).jpg', bytes);
    expect(key).toMatch(/^11111111-1111-1111-1111-111111111111\/\d{4}-\d{2}\/[0-9a-f-]+-E2E photo _1_\.jpg$/);

    expect(fake.buckets).toHaveLength(1);
    expect(fake.buckets[0]).toMatchObject({ id: env.supabaseBucket, public: false });
    expect(Buffer.compare(await storage.read(key), bytes)).toBe(0);
    expect(Buffer.compare(await readStoredFile(key), bytes)).toBe(0); // the same for code outside Nest (channel adapters)

    await storage.save('11111111-1111-1111-1111-111111111111', 'second.txt', Buffer.from('two'));
    expect(fake.buckets).toHaveLength(1); // the bucket is not made again
  });

  it('the new secret key (sb_secret_…) is sent in the apikey header only', async () => {
    env.supabaseServiceKey = 'sb_secret_e2e';
    const storage = app.get(FileStorage);
    const key = await storage.save('11111111-1111-1111-1111-111111111111', 'new-key.txt', Buffer.from('new key works'));
    expect(fake.lastHeaders().apikey).toBe('sb_secret_e2e');
    expect(fake.lastHeaders().authorization).toBeUndefined();
    expect((await storage.read(key)).toString()).toBe('new key works');
    env.supabaseServiceKey = 'e2e-service-key';
  });

  it('a wrong service key is a clear error, not a lost file', async () => {
    env.supabaseServiceKey = 'wrong';
    await expect(app.get(FileStorage).save('11111111-1111-1111-1111-111111111111', 'x.txt', Buffer.from('x'))).rejects.toThrow(/Supabase Storage/);
    env.supabaseServiceKey = 'e2e-service-key';
  });

  it('a website visitor sends a file → saved in Supabase, shown to the agent, opens from its link; bad types are refused', async () => {
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Files Web', channel_type: 'web' }).expect(201)).body;
    const token = inbox.channel_key;
    const visitor = (await http_().post('/widget/sessions').send({ token, name: 'E2E File Visitor' }).expect(201)).body.visitor_token;
    const upload = (name: string, type: string, content: Buffer, fields: Record<string, string> = {}) => {
      let r = http_().post('/widget/messages/file').set('x-visitor-token', visitor).field('token', token);
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach('file', content, { filename: name, contentType: type });
    };

    await upload('page.html', 'text/html', Buffer.from('<script>alert(1)</script>')).expect(400);
    await upload('logo.svg', 'image/svg+xml', Buffer.from('<svg onload="alert(1)"/>')).expect(400);
    await upload('run.exe', 'application/x-msdownload', Buffer.from('MZ')).expect(400);

    const sent = (await upload('E2E-receipt.pdf', 'application/pdf', Buffer.from('%PDF-1.4 e2e receipt'), { content: 'E2E my receipt' }).expect(201)).body;
    expect(sent).toMatchObject({ kind: 'incoming', content: 'E2E my receipt' });

    // The file is saved a moment after the answer
    let attachment: any;
    for (let i = 0; i < 20 && !attachment; i++) {
      const messages = (await api(app, alex).get(`/tickets/${sent.ticket_id}/messages`).expect(200)).body;
      attachment = messages.find((m: any) => m.id === sent.id)?.message_attachments[0];
      if (!attachment) await new Promise((r) => setTimeout(r, 500));
    }
    expect(attachment).toMatchObject({ file_name: 'E2E-receipt.pdf', content_type: 'application/pdf' });
    expect([...fake.objects.keys()].some((k) => k.endsWith('E2E-receipt.pdf'))).toBe(true); // it is in Supabase, not on the disk

    const link = new URL(attachment.url);
    const file = await http_().get(link.pathname).expect(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(file.body.toString()).toBe('%PDF-1.4 e2e receipt');
  });
});
