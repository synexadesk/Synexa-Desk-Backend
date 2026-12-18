import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { env } from '../src/config/env';
import { ABC, adminDb, ALEX_MEMBER, api, cleanUp, login, startApp } from './helpers';

// The Playground: the real AI is asked, but nothing real is saved or changed
describe('Captain Playground', () => {
  let app: INestApplication;
  let alex: string;
  let fakeAi: http.Server;
  const asked: any[] = [];
  let assistantId: string;

  const count = async (table: string) => {
    const db = await adminDb();
    try {
      return Number((await db.query(`SELECT count(*) FROM ${table} WHERE tenant_id = $1`, [ABC])).rows[0].count);
    } finally {
      await db.end();
    }
  };

  beforeAll(async () => {
    fakeAi = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        asked.push({ url: req.url, token: req.headers['x-service-token'], body });
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            run_id: body.run_id, outcome: 'replied', text: 'Test answer', confidence: 0.9, intent: 'general_faq', sentiment: 'neutral',
            sources: [], tools_used: [{ name: 'get_order_status', ok: true }], guard: { input: 'ok', output: 'ok' },
            usage: { model: 'mock-chat', input_tokens: 10, output_tokens: 5, latency_ms: 20 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => fakeAi.listen(0, '127.0.0.1', resolve));
    Object.assign(env, { aiServiceUrl: `http://127.0.0.1:${(fakeAi.address() as AddressInfo).port}`, serviceToken: 'e2e-service-token' });
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');

    const db = await adminDb();
    try {
      assistantId = (
        await db.query(
          `INSERT INTO captain_assistants (tenant_id, name, instructions, reviewer_member_id) VALUES ($1, 'E2E Playground Helper', 'Be polite.', $2) RETURNING id`,
          [ABC, ALEX_MEMBER],
        )
      ).rows[0].id;
      await db.query(`INSERT INTO captain_rules (tenant_id, assistant_id, kind, content, position) VALUES ($1, $2, 'guardrail', 'Saved guardrail', 1)`, [ABC, assistantId]);
      await db.query(
        `INSERT INTO captain_tools (tenant_id, assistant_id, name, description, method, endpoint_url) VALUES
           ($1, $2, 'e2e_lookup', 'Reads a parcel', 'GET', 'https://api.example.com/parcel'),
           ($1, $2, 'e2e_cancel', 'Cancels a parcel', 'POST', 'https://api.example.com/cancel')`,
        [ABC, assistantId],
      );
    } finally {
      await db.end();
    }
  });
  afterAll(async () => {
    await app.close();
    await new Promise((resolve) => fakeAi.close(resolve));
    const db = await adminDb();
    try {
      await db.query(`DELETE FROM captain_assistants WHERE name = 'E2E Playground Helper'`);
    } finally {
      await db.end();
    }
    await cleanUp();
  });

  it('asks the AI as a playground test and saves nothing', async () => {
    const before = { tickets: await count('tickets'), messages: await count('messages'), runs: await count('captain_runs') };
    const res = await api(app, alex).post('/captain/playground', { assistant_id: assistantId, message: 'Where is my parcel?', history: [{ from: 'customer', text: 'Hi' }, { from: 'assistant', text: 'Hello!' }] });
    expect(res.status).toBe(201);

    expect(res.body).toMatchObject({ text: 'Test answer', outcome: 'replied', skipped_tools: ['e2e_cancel'] });
    const sent = asked[asked.length - 1];
    expect(sent).toMatchObject({ url: '/v1/reply', token: 'e2e-service-token' });
    expect(sent.body.ticket).toMatchObject({ id: 'playground', playground: true, real: false });
    expect(sent.body.assistant.tools.map((t: any) => t.name)).toEqual(['e2e_lookup']); // only the tool that reads
    expect(sent.body.assistant.guardrails).toEqual(['Saved guardrail']);
    expect(sent.body.history.map((h: any) => h.text)).toEqual(['Hi', 'Hello!', 'Where is my parcel?']);

    expect({ tickets: await count('tickets'), messages: await count('messages'), runs: await count('captain_runs') }).toEqual(before);
  });

  it('the test setup replaces the saved rules, scenarios and adds temporary knowledge', async () => {
    await api(app, alex)
      .post('/captain/playground', {
        assistant_id: assistantId,
        message: 'Refund?',
        guardrails: ['Test guardrail'],
        guidelines: ['Test guideline'],
        scenarios: [{ title: 'Refunds', instruction: 'Explain the refund steps' }],
        knowledge: 'Refunds take 5 days.',
      })
      .expect(201);
    const body = asked[asked.length - 1].body;
    expect(body.assistant).toMatchObject({ guardrails: ['Test guardrail'], guidelines: ['Test guideline'] });
    expect(body.assistant.scenarios).toEqual([{ title: 'Refunds', description: '', instruction: 'Explain the refund steps' }]);
    expect(body.assistant.instructions).toContain('Refunds take 5 days.');
  });

  it('refuses bad input', async () => {
    await api(app, alex).post('/captain/playground', { assistant_id: assistantId, message: '' }).expect(400);
    await api(app, alex).post('/captain/playground', { assistant_id: '11111111-1111-4111-8111-111111111111', message: 'hi' }).expect(400);
    await api(app, alex).post('/captain/playground', { assistant_id: assistantId, message: 'hi', history: [{ from: 'boss', text: 'x' }] }).expect(400);
  });
});
