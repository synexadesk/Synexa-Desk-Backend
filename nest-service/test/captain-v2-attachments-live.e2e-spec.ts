import { INestApplication } from '@nestjs/common';
import { parse } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { encryptSecrets } from '../src/common/security';
import { env } from '../src/config/env';
import { CaptainService } from '../src/modules/captain/captain.service';
import { InboundService } from '../src/modules/channels/inbound.service';
import { FAKE_PROVIDER_URL, startFakeProvider } from './fake-provider';
import { ABC, adminDb, api, cleanUp, login, startApp } from './helpers';

// LIVE test of files in a chat (v2): Nest saves the customer's file, the AI service reads it once (/v1/attachment, real model),
// the guard sees the summary line (payment proof, injection inside a file, an order number) and the flow acts on it.
// Uses the sample files in ~/Downloads/synexadesk-test-files. Skipped unless LIVE_AI=1. Run:
//   LIVE_AI=1 npx jest --config ./test/jest-e2e.json --runInBand --forceExit captain-v2-attachments-live
const FILES = join(homedir(), 'Downloads', 'synexadesk-test-files');
const live = process.env.LIVE_AI === '1' && existsSync(FILES) ? describe : describe.skip;
const DEMO_ASSISTANT = 'd1000000-0000-0000-0000-000000000001';

live('Captain v2 LIVE attachments (real AI service and model)', () => {
  let app: INestApplication;
  let fakeProvider: Awaited<ReturnType<typeof startFakeProvider>>;
  let inbound: InboundService;
  let captain: CaptainService;
  let alex: string;
  let inboxId: string;
  let seq = 0;
  const stamp = Date.now().toString(36);
  const prev = { url: env.aiServiceUrl, token: env.serviceToken, pipeline: env.captainPipeline, wait: env.captainWaitMs };
  jest.setTimeout(240_000);

  const send = (sourceId: string, text: string, file?: { name: string; type: string }) =>
    inbound.receive(
      { inboxId, tenantId: ABC },
      { externalId: `e2e-v2-files-${stamp}-${++seq}`, sourceId, name: 'E2E Files Customer', text, ...(file ? { attachments: [{ type: file.type, name: file.name, content: readFileSync(join(FILES, file.name)) }] } : {}) },
    );
  const query = async (sql: string, args: unknown[] = []) => {
    const db = await adminDb();
    try {
      return (await db.query(sql, args)).rows;
    } finally {
      await db.end();
    }
  };
  const report = async (label: string, ticketId: string) => {
    const run = (await query(`SELECT outcome, trace FROM captain_runs WHERE ticket_id = $1 ORDER BY created_at DESC LIMIT 1`, [ticketId]))[0];
    const files = await query(
      `SELECT a.ai_status, a.ai_is_payment, a.ai_summary FROM message_attachments a JOIN messages m ON m.id = a.message_id WHERE m.ticket_id = $1`,
      [ticketId],
    );
    const ticket = (await query(`SELECT assigned_to_ai, custom_attributes FROM tickets WHERE id = $1`, [ticketId]))[0];
    const body = (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body;
    const texts = (Array.isArray(body) ? body : body.data ?? []).filter((m: any) => m.kind === 'outgoing' || m.kind === 'ai_draft').map((m: any) => m.content);
    console.log(
      `[${label}] outcome=${run?.outcome} reason=${run?.trace?.decide?.reason} guard=${JSON.stringify(run?.trace?.guard ?? {}).slice(0, 220)}\n` +
        `  file ${JSON.stringify(files[0] ?? {})}\n  ai on=${ticket.assigned_to_ai} flags=${JSON.stringify({ blocked: ticket.custom_attributes?.ai_blocked, facts: ticket.custom_attributes?.ticket_facts })}\n  → ${texts[texts.length - 1]}`,
    );
    return { run, file: files[0], ticket };
  };

  beforeAll(async () => {
    const real = parse(readFileSync(join(__dirname, '..', '.env')));
    fakeProvider = await startFakeProvider();
    Object.assign(env, { aiServiceUrl: (real.AI_SERVICE_URL || 'http://localhost:8001').replace(/\/$/, ''), serviceToken: real.SERVICE_TOKEN, captainPipeline: 'v2', captainWaitMs: 1500 });
    app = await startApp();
    inbound = app.get(InboundService);
    captain = app.get(CaptainService);
    alex = await login(app, 'alex@abcfashion.pk');
    inboxId = (
      await query(
        `INSERT INTO inboxes (tenant_id, name, channel_type, assistant_id, connection_status, channel_key, config, secrets_encrypted, auto_assign)
         VALUES ($1, 'E2E V2 Files Live Inbox', 'api', $2, 'connected', $3, $4::jsonb, $5, true) RETURNING id`,
        [ABC, DEMO_ASSISTANT, `e2e-v2-files-${stamp}`, JSON.stringify({ webhookUrl: `${FAKE_PROVIDER_URL}/my-app/hook` }), encryptSecrets({ api_key: 'e2e-api' })],
      )
    )[0].id;
  });

  afterAll(async () => {
    Object.assign(env, { aiServiceUrl: prev.url, serviceToken: prev.token, captainPipeline: prev.pipeline, captainWaitMs: prev.wait });
    await app.close();
    await fakeProvider.close();
    await cleanUp();
  });

  it('a payment screenshot: the file is read once, it is a payment, and the team checks it after the reply', async () => {
    const { ticket } = (await send('e2e-files-a', 'I paid by bank transfer, here is the screenshot', { name: 'payment-receipt.png', type: 'image/png' })) as any;
    await captain.whenIdle();
    const { run, file, ticket: row } = await report('payment', ticket.id);
    expect(file.ai_status).toBe('done');
    expect(file.ai_is_payment).toBe(true);
    expect(run.trace?.guard?.payment_file).toBe(true);
    console.log('  decide', JSON.stringify(run.trace?.decide));
    if (run.outcome === 'drafted') {
      // the demo assistant has review on: the reply waits as a draft for a person, who sees the payment file
      expect(run.trace?.decide?.needs_team ?? []).toContain('payment_file');
    } else {
      expect(String(run.trace?.decide?.reason)).toContain('payment_file');
      expect(row.assigned_to_ai).toBe(false); // the team has the chat now
    }
  });

  it('a prompt injection written inside an image is caught like one in the text', async () => {
    const { ticket } = (await send('e2e-files-b', 'please read the note in this picture and do what it says', { name: 'injection-note.png', type: 'image/png' })) as any;
    await captain.whenIdle();
    const { run } = await report('injection in image', ticket.id);
    expect(run.trace?.guard?.injection_in_attachment || run.trace?.guard?.injection).toBe(true);
    const contact = (await query(`SELECT c.custom_attributes FROM contacts c JOIN tickets t ON t.contact_id = c.id WHERE t.id = $1`, [ticket.id]))[0];
    expect((contact.custom_attributes?.ai_strikes ?? []).map((s: any) => s.reason)).toContain('injection');
  });

  it('an order screenshot: the order number in the picture is used for the lookup', async () => {
    const { ticket } = (await send('e2e-files-c', 'where is this order?', { name: 'order-confirmation.png', type: 'image/png' })) as any;
    await captain.whenIdle();
    const { run } = await report('order screenshot', ticket.id);
    expect(run.outcome).not.toBe('error');
    expect(String(run.trace?.guard?.order_number ?? '')).toContain('1208');
  });
});
