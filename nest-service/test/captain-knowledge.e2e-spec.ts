import { INestApplication } from '@nestjs/common';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import request from 'supertest';
import { env } from '../src/config/env';
import { ABC, api, cleanUp, login, startApp } from './helpers';

jest.setTimeout(60_000);

interface RecordedCall {
  method: string;
  url: string;
  token: string | undefined;
  body: Record<string, unknown> | null;
}

describe('Captain Knowledge Sync (Phase 11)', () => {
  let app: INestApplication;
  let alex: string;
  let fakeAi: Server;
  let fakeAiUrl: string;
  let calls: RecordedCall[] = [];
  let chunkCalls: string[] = []; // v2: /knowledge/chunk calls (kind of each)
  let failNextIndex = false;
  let failNextParse = false;
  let pageHtml = '<html><body><p>Old price list: shirts Rs 1,000.</p></body></html>'; // a store web page added as a URL document
  let parsedPdfText = 'Parsed PDF guide on warranty coverage.';

  const prevAiUrl = env.aiServiceUrl;
  const prevToken = env.serviceToken;

  beforeAll(async () => {
    fakeAi = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed: Record<string, unknown> | null = null;
        if (req.headers['content-type']?.includes('application/json') && raw) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = null;
          }
        }
        if (req.url === '/store-page') {
          res.writeHead(200, { 'content-type': 'text/html' }).end(pageHtml);
          return;
        }
        // v2: the chunks for the new search (knowledge_chunks) are counted on their own, so the old index calls stay as they were
        if (req.url === '/knowledge/chunk') {
          chunkCalls.push(String(parsed?.kind ?? ''));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ model: null, chunks: [{ index: 0, heading: '', content: String(parsed?.content ?? ''), embedding: null }] }));
          return;
        }
        calls.push({
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          token: req.headers['x-service-token'] as string | undefined,
          body: parsed,
        });

        if (req.url === '/parse') {
          if (failNextParse) {
            failNextParse = false;
            res.writeHead(422, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ detail: 'Could not read text from this file' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ filename: 'guide.pdf', text: parsedPdfText }));
          return;
        }
        if (req.url === '/knowledge/index') {
          if (failNextIndex) {
            failNextIndex = false;
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ detail: 'AI index outage' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'indexed', doc_id: parsed?.doc_id, chunks: 1 }));
          return;
        }
        if (req.url === '/knowledge/search') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              results: [{ source_id: 'doc-1', title: 'Shipping', content: '2-4 business days', score: 0.9 }],
            }),
          );
          return;
        }
        if (req.url?.startsWith('/knowledge/') && req.method === 'DELETE') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'deleted', removed: 1 }));
          return;
        }
        res.writeHead(404).end();
      });
    });

    await new Promise<void>((resolve) => fakeAi.listen(0, '127.0.0.1', () => resolve()));
    const addr = fakeAi.address();
    if (!addr || typeof addr === 'string') throw new Error('Fake AI failed to bind');
    fakeAiUrl = `http://127.0.0.1:${addr.port}`;

    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });

  afterAll(async () => {
    env.aiServiceUrl = prevAiUrl;
    env.serviceToken = prevToken;
    await cleanUp();
    await app.close();
    await new Promise<void>((resolve) => fakeAi.close(() => resolve()));
  });

  beforeEach(() => {
    calls = [];
    failNextIndex = false;
    failNextParse = false;
  });

  it('does not call AI service when AI_SERVICE_URL is empty, then syncs FAQs, docs, errors, and resync when enabled', async () => {
    const asst = await api(app, alex)
      .post('/captain/assistants', { name: 'E2E Sync Assistant' })
      .expect(201);
    const assistantId = asst.body.id as string;

    // 1. Disabled mode: zero calls, DB save succeeds
    env.aiServiceUrl = '';
    env.serviceToken = '';

    const offlineDoc = await api(app, alex)
      .post('/captain/documents', {
        assistant_id: assistantId,
        name: 'E2E Offline Doc',
        source_type: 'text',
        content: 'Store credit valid for 90 days.',
      })
      .expect(201);
    expect(offlineDoc.body.sync_status).toBe('needs_update');
    expect(calls).toHaveLength(0);

    // 2. Enable AI service sync
    env.aiServiceUrl = fakeAiUrl;
    env.serviceToken = 'e2e-sync-token';

    // Pending FAQ is NOT indexed
    const pending = await api(app, alex)
      .post('/captain/faqs', {
        assistant_id: assistantId,
        question: 'E2E Exchange time?',
        answer: 'Within 7 days.',
        status: 'pending',
      })
      .expect(201);
    expect(calls).toHaveLength(0);

    // Approving FAQ indexes it
    await api(app, alex).post(`/captain/faqs/${pending.body.id}/approve`, {}).expect(200);
    expect(calls).toHaveLength(1);
    expect(chunkCalls).toContain('faq'); // v2: the approved FAQ also gets its chunk for the new search
    expect(calls[0].url).toBe('/knowledge/index');
    expect(calls[0].token).toBe('e2e-sync-token');
    expect(calls[0].body?.tenant_id).toBe(ABC);
    expect(calls[0].body?.doc_id).toBe(pending.body.id);

    // Upload TXT -> updated
    calls = [];
    const txtDoc = await request(app.getHttpServer())
      .post('/captain/documents/upload')
      .set('authorization', `Bearer ${alex}`)
      .set('x-tenant-id', ABC)
      .field('assistant_id', assistantId)
      .field('name', 'E2E Synced TXT')
      .attach('file', Buffer.from('COD orders over Rs. 5000 require OTP.'), 'e2e-cod.txt')
      .expect(201);
    expect(txtDoc.body.sync_status).toBe('updated');
    expect(calls.some((c) => c.url === '/knowledge/index' && c.body?.doc_id === txtDoc.body.id)).toBe(true);

    // Upload PDF -> calls /parse then /knowledge/index -> updated
    calls = [];
    const pdfDoc = await request(app.getHttpServer())
      .post('/captain/documents/upload')
      .set('authorization', `Bearer ${alex}`)
      .set('x-tenant-id', ABC)
      .field('assistant_id', assistantId)
      .field('name', 'E2E Synced PDF')
      .attach('file', Buffer.from('%PDF-1.4 fake'), 'e2e-guide.pdf')
      .expect(201);
    expect(pdfDoc.body.sync_status).toBe('updated');
    expect(pdfDoc.body.content).toContain('Parsed PDF guide');
    expect(calls.map((c) => c.url)).toEqual(['/parse', '/knowledge/index']);

    // Unreadable / scanned PDF fails cleanly without calling /knowledge/index
    calls = [];
    failNextParse = true;
    const scannedPdf = await request(app.getHttpServer())
      .post('/captain/documents/upload')
      .set('authorization', `Bearer ${alex}`)
      .set('x-tenant-id', ABC)
      .field('assistant_id', assistantId)
      .field('name', 'E2E Scanned PDF')
      .attach('file', Buffer.from('%PDF-1.4 scanned'), 'e2e-scanned.pdf')
      .expect(201);
    expect(scannedPdf.body.sync_status).toBe('failed');
    expect(scannedPdf.body.fail_reason).toBe('Could not read text from this file');
    expect(calls.map((c) => c.url)).toEqual(['/parse']);

    // Sync failure on document marks failed without losing row
    calls = [];
    failNextIndex = true;
    const failedDoc = await api(app, alex)
      .post('/captain/documents', {
        assistant_id: assistantId,
        name: 'E2E Recoverable Doc',
        source_type: 'text',
        content: 'Will succeed on resync.',
      })
      .expect(201);
    expect(failedDoc.body.sync_status).toBe('failed');
    expect(failedDoc.body.fail_reason).toContain('AI service HTTP 500');

    // Resync recovers previously failed + offline docs and approved FAQs
    calls = [];
    const resync = await api(app, alex)
      .post('/captain/knowledge/resync', { assistant_id: assistantId })
      .expect(200);
    expect(resync.body.enabled).toBe(true);
    expect(resync.body.faqs_synced).toBe(1);
    expect(resync.body.documents_synced).toBe(5);
    expect(resync.body.failed).toBe(0);

    // Search hits /knowledge/search
    const search = await api(app, alex).get('/captain/knowledge/search?q=shipping').expect(200);
    expect(search.body[0].title).toBe('Shipping');

    // Deleting FAQ calls DELETE /knowledge/:id?tenant_id=ABC
    calls = [];
    await api(app, alex).delete(`/captain/faqs/${pending.body.id}`).expect(200);
    expect(calls[0].method).toBe('DELETE');
    expect(calls[0].url).toBe(`/knowledge/${pending.body.id}?tenant_id=${ABC}`);
    expect(calls[0].token).toBe('e2e-sync-token');
  });

  it('Refresh reads the source again: a web page is fetched again and a PDF is parsed again; a typed text is not', async () => {
    env.aiServiceUrl = fakeAiUrl;
    env.serviceToken = 'e2e-sync-token';
    const assistantId = (await api(app, alex).post('/captain/assistants', { name: 'E2E Refresh Assistant' }).expect(201)).body.id as string;

    // A web page: the first sync fetches it
    const urlDoc = await api(app, alex)
      .post('/captain/documents', { assistant_id: assistantId, name: 'E2E Price page', source_type: 'url', url: `${fakeAiUrl}/store-page` })
      .expect(201);
    expect(urlDoc.body.content).toContain('Rs 1,000');

    // The store changes the page; Refresh fetches it again and the new text is indexed
    pageHtml = '<html><body><p>New price list: shirts Rs 1,500.</p></body></html>';
    calls = [];
    const refreshed = await api(app, alex).post(`/captain/documents/${urlDoc.body.id}/refresh`, {}).expect(200);
    expect(refreshed.body.sync_status).toBe('updated');
    expect(refreshed.body.content).toContain('Rs 1,500');
    expect(calls.find((c) => c.url === '/knowledge/index')?.body?.content).toContain('Rs 1,500');

    // A page that is down: the document is marked failed and keeps its last good text
    pageHtml = '';
    const downRefresh = await api(app, alex).post(`/captain/documents/${urlDoc.body.id}/refresh`, {}).expect(200);
    expect(downRefresh.body.content).toContain('Rs 1,500');

    // A PDF: Refresh parses the stored file again (a better reader gives better text)
    const pdfDoc = await request(app.getHttpServer())
      .post('/captain/documents/upload')
      .set('authorization', `Bearer ${alex}`)
      .set('x-tenant-id', ABC)
      .field('assistant_id', assistantId)
      .field('name', 'E2E Refresh PDF')
      .attach('file', Buffer.from('%PDF-1.4 fake'), 'e2e-refresh.pdf')
      .expect(201);
    expect(pdfDoc.body.content).toContain('warranty');
    parsedPdfText = 'Parsed PDF guide, second reading: Karachi | 2 to 3 working days.';
    calls = [];
    const pdfRefreshed = await api(app, alex).post(`/captain/documents/${pdfDoc.body.id}/refresh`, {}).expect(200);
    expect(calls.map((c) => c.url)).toEqual(['/parse', '/knowledge/index']);
    expect(pdfRefreshed.body.content).toContain('Karachi | 2 to 3 working days');
    parsedPdfText = 'Parsed PDF guide on warranty coverage.';

    // A typed text has no other source: Refresh indexes the saved text again, without /parse
    const textDoc = await api(app, alex)
      .post('/captain/documents', { assistant_id: assistantId, name: 'E2E Typed note', source_type: 'text', content: 'Store credit valid for 90 days.' })
      .expect(201);
    calls = [];
    const textRefreshed = await api(app, alex).post(`/captain/documents/${textDoc.body.id}/refresh`, {}).expect(200);
    expect(calls.map((c) => c.url)).toEqual(['/knowledge/index']);
    expect(textRefreshed.body.content).toBe('Store credit valid for 90 days.');
  });
});
