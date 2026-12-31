import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { encryptSecrets } from '../src/common/security';
import { TicketEvents } from '../src/common/ticket-events';
import { env } from '../src/config/env';
import { InboundService } from '../src/modules/channels/inbound.service';
import { CaptainService } from '../src/modules/captain/captain.service';
import { FAKE_PROVIDER_URL, startFakeProvider } from './fake-provider';
import { ABC, adminDb, ALEX_MEMBER, api, cleanUp, login, startApp } from './helpers';

interface FakeAiRequest {
  headers: http.IncomingHttpHeaders;
  body: any;
}

async function startFakeAiServer() {
  const requests: FakeAiRequest[] = [];
  let nextReply: ((body: any) => { status?: number; payload: object }) = (body) => ({
    payload: {
      run_id: body.run_id,
      outcome: 'replied',
      text: 'Your order is on the way!',
      confidence: 0.9,
      intent: 'order_status',
      sentiment: 'neutral',
      sources: [],
      tools_used: [],
      guard: { input: 'ok', output: 'ok' },
      usage: { model: 'mock-chat', input_tokens: 120, output_tokens: 30, latency_ms: 45 },
    },
  });

  // POST /v1/priority (a chat the AI does not answer): kept apart, so `requests` stays the AI's reply calls only
  const priorityRequests: FakeAiRequest[] = [];
  let nextPriority: (body: any) => { status?: number; payload: object } = () => ({ payload: { priority: 'normal', topic: null, label: null, source: 'rules' } });

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const forPriority = req.url === '/v1/priority';
      (forPriority ? priorityRequests : requests).push({ headers: req.headers, body });
      const { status = 200, payload } = (forPriority ? nextPriority : nextReply)(body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    priorityRequests,
    setHandler: (fn: typeof nextReply) => {
      nextReply = fn;
    },
    setPriorityHandler: (fn: typeof nextPriority) => {
      nextPriority = fn;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Captain AI module (message_created -> /v1/reply -> outcome)', () => {
  let app: INestApplication;
  let fakeProvider: Awaited<ReturnType<typeof startFakeProvider>>;
  let fakeAi: Awaited<ReturnType<typeof startFakeAiServer>>;
  let inbound: InboundService;
  let events: TicketEvents;
  let captain: CaptainService;
  let alexToken: string;

  let assistantId: string;
  let aiInboxId: string;
  let noAiInboxId: string;
  let msgSeq = 0;

  // The AI runs in the background after the message is saved: wait for it to finish before checking the result
  const sendCustomerMessage = async (inboxId: string, sourceId: string, text: string) => {
    const result = await inbound.receive(
      { inboxId, tenantId: ABC },
      { externalId: `e2e-cap-${++msgSeq}`, sourceId, name: 'E2E Captain Customer', text },
    );
    await captain.whenIdle();
    return result;
  };

  beforeAll(async () => {
    fakeProvider = await startFakeProvider();
    fakeAi = await startFakeAiServer();
    app = await startApp();
    inbound = app.get(InboundService);
    events = app.get(TicketEvents);
    captain = app.get(CaptainService);
    alexToken = await login(app, 'alex@abcfashion.pk');

    const db = await adminDb();
    try {
      assistantId = (
        await db.query(
          `INSERT INTO captain_assistants (tenant_id, name, instructions, review_enabled, reviewer_member_id, handoff_message, resolution_message)
           VALUES ($1, 'E2E Captain Helper', 'Be polite and concise.', false, $2, 'Connecting you to our team now.', 'Glad we could help, closing ticket.')
           RETURNING id`,
          [ABC, ALEX_MEMBER],
        )
      ).rows[0].id;

      await db.query(
        `INSERT INTO captain_rules (tenant_id, assistant_id, kind, content, position)
         VALUES ($1, $2, 'guideline', 'Keep replies short', 1),
                ($1, $2, 'guardrail', 'Never promise a refund', 1)`,
        [ABC, assistantId],
      );

      await db.query(
        `INSERT INTO captain_tools (tenant_id, assistant_id, name, description, method, endpoint_url, auth_type, auth_config_encrypted, parameters)
         VALUES ($1, $2, 'e2e_track', 'Track parcel', 'POST', 'https://api.example.com/track', 'bearer', $3, '[{"name":"code","type":"string","required":true}]')`,
        [ABC, assistantId, encryptSecrets({ token: 'super-secret-tool-key' })],
      );

      const apiConfig = JSON.stringify({ webhookUrl: `${FAKE_PROVIDER_URL}/my-app/hook` });
      aiInboxId = (
        await db.query(
          `INSERT INTO inboxes (tenant_id, name, channel_type, assistant_id, connection_status, channel_key, config, secrets_encrypted, auto_assign)
           VALUES ($1, 'E2E Captain API Inbox', 'api', $2, 'connected', 'e2e-cap-api-key', $3::jsonb, $4, true) RETURNING id`,
          [ABC, assistantId, apiConfig, encryptSecrets({ api_key: 'e2e-api' })],
        )
      ).rows[0].id;

      noAiInboxId = (
        await db.query(
          `INSERT INTO inboxes (tenant_id, name, channel_type, assistant_id, connection_status, channel_key, config, secrets_encrypted)
           VALUES ($1, 'E2E No Captain Inbox', 'api', NULL, 'connected', 'e2e-no-cap-key', $2::jsonb, $3) RETURNING id`,
          [ABC, apiConfig, encryptSecrets({ api_key: 'e2e-api' })],
        )
      ).rows[0].id;
    } finally {
      await db.end();
    }
  });

  afterEach(() => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 500_000;
    fakeAi.requests.length = 0;
    fakeAi.priorityRequests.length = 0;
    fakeProvider.calls.length = 0;
  });

  afterAll(async () => {
    env.aiServiceUrl = '';
    await app.close();
    await fakeAi.close();
    await fakeProvider.close();
    await cleanUp();
  });

  it('does nothing when AI_SERVICE_URL is empty (feature OFF)', async () => {
    env.aiServiceUrl = '';
    const res = await sendCustomerMessage(aiInboxId, 'e2e-src-off', 'E2E Feature off test');
    expect(res.duplicate).toBe(false);
    expect(fakeAi.requests).toHaveLength(0);
    if (!res.duplicate) {
      const runs = (await api(app, alexToken).get(`/captain/runs?ticket_id=${res.ticket.id}`).expect(200)).body;
      expect(runs).toHaveLength(0);
    }
  });

  it('blocks in L1 gate: no assistant and ticket already taken by agent', async () => {
    env.aiServiceUrl = fakeAi.url;

    const noAssistant = await sendCustomerMessage(noAiInboxId, 'e2e-src-noai', 'E2E No assistant');
    expect(fakeAi.requests).toHaveLength(0);
    expect(noAssistant.duplicate).toBe(false);

    const agentTaken = await sendCustomerMessage(aiInboxId, 'e2e-src-agent', 'E2E Initial AI message');
    if (agentTaken.duplicate) throw new Error('unexpected duplicate');
    fakeAi.requests.length = 0;

    await api(app, alexToken).patch(`/tickets/${agentTaken.ticket.id}`, { assignee_member_id: ALEX_MEMBER }).expect(200);
    await sendCustomerMessage(aiInboxId, 'e2e-src-agent', 'E2E Follow up while agent owns ticket');
    expect(fakeAi.requests).toHaveLength(0);

    // Already-assigned ticket stays assigned to the same agent (not reassigned)
    const stayed = (await api(app, alexToken).get(`/tickets/${agentTaken.ticket.id}`).expect(200)).body;
    expect(stayed.assignee_member_id).toBe(ALEX_MEMBER);
  });

  it('blocks when monthly token budget exceeded: falls back to agent and writes error run', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 100; // prior run already recorded 150 tokens

    const overBudget = await sendCustomerMessage(aiInboxId, 'e2e-src-budget', 'E2E Over budget check');
    if (overBudget.duplicate) throw new Error('unexpected duplicate');
    expect(fakeAi.requests).toHaveLength(0);

    const runs = (await api(app, alexToken).get(`/captain/runs?ticket_id=${overBudget.ticket.id}`).expect(200)).body;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ outcome: 'error', error: 'budget_exceeded' });

    const budgetTicket = (await api(app, alexToken).get(`/tickets/${overBudget.ticket.id}`).expect(200)).body;
    expect(budgetTicket.assigned_to_ai).toBe(false);
    expect(budgetTicket.assignee_member_id).toBeTruthy();
  });

  it('falls back to agent and notifies when gate blocks an assigned_to_ai ticket (audience mismatch)', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;
    const db = await adminDb();
    try {
      await db.query(
        `UPDATE captain_assistants SET audience_mode = 'specific', audience_conditions = '[{"attribute":"channel","operator":"equals","value":"whatsapp"}]'::jsonb WHERE id = $1`,
        [assistantId],
      );
      const blocked = await sendCustomerMessage(aiInboxId, 'e2e-src-audience', 'E2E Audience mismatch');
      if (blocked.duplicate) throw new Error('unexpected duplicate');
      expect(fakeAi.requests).toHaveLength(0);

      const blockedTicket = (await api(app, alexToken).get(`/tickets/${blocked.ticket.id}`).expect(200)).body;
      expect(blockedTicket.assigned_to_ai).toBe(false);
      expect(blockedTicket.assignee_member_id).toBeTruthy();

      const notif = (
        await db.query(
          `SELECT type, recipient_member_id FROM notifications WHERE ticket_id = $1 AND type = 'assigned'`,
          [blocked.ticket.id],
        )
      ).rows;
      expect(notif).toHaveLength(1);
      expect(notif[0].recipient_member_id).toBe(blockedTicket.assignee_member_id);
    } finally {
      await db.query(`UPDATE captain_assistants SET audience_mode = 'everyone', audience_conditions = '[]'::jsonb WHERE id = $1`, [assistantId]);
      await db.end();
    }
  });

  it('handles replied, masks PII/omits secrets, and ignores duplicate events and agent replies', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0; // unlimited
    fakeAi.setHandler((body) => ({
      payload: {
        run_id: body.run_id,
        outcome: 'replied',
        text: 'Your order is shipped and arriving tomorrow.',
        confidence: 0.92,
        intent: 'order_status',
        sentiment: 'neutral',
        sources: [],
        tools_used: [{ name: 'get_order_status', ok: true }],
        guard: { input: 'ok', output: 'ok' },
        usage: { model: 'mock-chat', input_tokens: 90, output_tokens: 25, latency_ms: 35 },
      },
    }));

    const res = await sendCustomerMessage(
      aiInboxId,
      'e2e-src-replied',
      'E2E My card 4111-2222-3333-4444 and password is secret99',
    );
    if (res.duplicate) throw new Error('unexpected duplicate');

    expect(fakeAi.requests).toHaveLength(1);
    const reqSent = fakeAi.requests[0];
    expect(reqSent.headers['x-service-token']).toBe(env.serviceToken);
    expect(JSON.stringify(reqSent.body)).not.toContain('4111-2222-3333-4444');
    expect(JSON.stringify(reqSent.body)).not.toContain('secret99');
    expect(JSON.stringify(reqSent.body)).not.toContain('super-secret-tool-key');
    expect(JSON.stringify(reqSent.body)).not.toContain('api.example.com');
    expect(reqSent.body.history[0].text).toContain('[MASKED_CARD]');
    expect(reqSent.body.history[0].text).toContain('[MASKED_SECRET]');
    expect(reqSent.body.assistant.tools[0]).toMatchObject({ name: 'e2e_track', description: 'Track parcel' });

    // Outbound delivered + SLA first_replied_at updated
    expect(fakeProvider.calls.some((c) => c.path === '/my-app/hook' && c.body?.text?.includes('shipped'))).toBe(true);
    const ticketAfter = (await api(app, alexToken).get(`/tickets/${res.ticket.id}`).expect(200)).body;
    expect(ticketAfter.first_replied_at).toBeTruthy();
    expect(ticketAfter.ticket_labels.map((l: any) => l.labels.title)).toContain('ai-reply'); // automatic label

    // Repeated message_created event does not run twice
    await events.emit('message_created', { tenantId: ABC, ticketId: res.ticket.id, message: { id: res.message.id, content: 'repeat' } });
    await captain.whenIdle();
    expect(fakeAi.requests).toHaveLength(1);

    // Agent reply does not trigger Captain
    const agentMsg = (await api(app, alexToken).post(`/tickets/${res.ticket.id}/messages`, { kind: 'outgoing', content: 'E2E Agent note' }).expect(201)).body;
    await events.emit('message_created', { tenantId: ABC, ticketId: res.ticket.id, message: { id: agentMsg.id, content: agentMsg.content } });
    await captain.whenIdle();
    expect(fakeAi.requests).toHaveLength(1);
  });

  it('handles drafted outcome and integrates with existing draft send flow', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;

    fakeAi.setHandler((body) => ({
      payload: {
        run_id: body.run_id,
        outcome: 'drafted',
        text: 'Draft reply awaiting review.',
        confidence: 0.75,
        intent: 'general',
        sentiment: 'neutral',
        sources: [],
        tools_used: [],
        guard: { input: 'ok', output: 'ok' },
        usage: { model: 'mock-chat', input_tokens: 50, output_tokens: 15, latency_ms: 20 },
      },
    }));
    const drafted = await sendCustomerMessage(aiInboxId, 'e2e-src-draft', 'E2E Draft test');
    if (drafted.duplicate) throw new Error('unexpected duplicate');
    const msgs = (await api(app, alexToken).get(`/tickets/${drafted.ticket.id}/messages`).expect(200)).body;
    const draftMsg = msgs.find((m: any) => m.kind === 'ai_draft');
    expect(draftMsg).toBeTruthy();
    expect(draftMsg.draft.status).toBe('waiting');
    // Approving the draft must really send it to the customer's channel (before, it was only saved)
    const approved = (await api(app, alexToken).post(`/tickets/${drafted.ticket.id}/drafts/${draftMsg.id}/send`, {}).expect(200)).body;
    expect(approved).toMatchObject({ kind: 'outgoing', sender_type: 'assistant', content: 'Draft reply awaiting review.', delivery_status: 'sent' });
    // After the review: "ai-review" is gone and "ai-reply" is on
    const reviewed = (await api(app, alexToken).get(`/tickets/${drafted.ticket.id}`).expect(200)).body.ticket_labels.map((l: any) => l.labels.title);
    expect(reviewed).toContain('ai-reply');
    expect(reviewed).not.toContain('ai-review');
  });

  it('handles handed_off outcome: sends handoff message, takes off AI, assigns agent', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;

    fakeAi.setHandler((body) => ({
      payload: {
        run_id: body.run_id,
        outcome: 'handed_off',
        text: 'Handing over.',
        confidence: 0.4,
        intent: 'human_handoff',
        sentiment: 'negative',
        sources: [],
        tools_used: [],
        guard: { input: 'ok', output: 'ok' },
        usage: { model: 'mock-chat', input_tokens: 50, output_tokens: 10, latency_ms: 20 },
      },
    }));
    const handed = await sendCustomerMessage(aiInboxId, 'e2e-src-handoff', 'E2E Talk to human');
    if (handed.duplicate) throw new Error('unexpected duplicate');
    const handedTicket = (await api(app, alexToken).get(`/tickets/${handed.ticket.id}`).expect(200)).body;
    expect(handedTicket.assigned_to_ai).toBe(false);
    expect(handedTicket.assignee_member_id).toBeTruthy();
    expect(handedTicket.ticket_labels.map((l: any) => l.labels.title)).toContain('escalated'); // automatic label
    expect(fakeProvider.calls.some((c) => c.body?.text === 'Connecting you to our team now.')).toBe(true);
  });

  it('handles resolved outcome: sends resolution message and solves ticket', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;

    fakeAi.setHandler((body) => ({
      payload: {
        run_id: body.run_id,
        outcome: 'resolved',
        text: 'Closing.',
        confidence: 0.95,
        intent: 'resolved',
        sentiment: 'positive',
        sources: [],
        tools_used: [],
        guard: { input: 'ok', output: 'ok' },
        usage: { model: 'mock-chat', input_tokens: 40, output_tokens: 10, latency_ms: 15 },
      },
    }));
    const resolved = await sendCustomerMessage(aiInboxId, 'e2e-src-resolved', 'E2E Thanks, solved!');
    if (resolved.duplicate) throw new Error('unexpected duplicate');
    const solvedTicket = (await api(app, alexToken).get(`/tickets/${resolved.ticket.id}`).expect(200)).body;
    expect(solvedTicket.status).toBe('solved');
    expect(solvedTicket.assigned_to_ai).toBe(false);
    expect(solvedTicket.ticket_labels.map((l: any) => l.labels.title)).toContain('resolved'); // automatic label
    expect(fakeProvider.calls.some((c) => c.body?.text === 'Glad we could help, closing ticket.')).toBe(true);
  });

  // The note the team sees under a chat the AI could not answer (with the Retry button)
  const failureNotes = async (ticketId: string) =>
    (await api(app, alexToken).get(`/tickets/${ticketId}/messages`).expect(200)).body.filter((m: any) => m.content_attributes?.type === 'ai_failed');

  it('AI service down (HTTP 500): a person takes the chat, the customer is told, a note says why, an error run is written', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;

    fakeAi.setHandler(() => ({ status: 500, payload: { detail: 'Internal error' } }));
    const failed = await sendCustomerMessage(aiInboxId, 'e2e-src-fail', 'E2E AI down test');
    if (failed.duplicate) throw new Error('unexpected duplicate');
    expect(fakeProvider.calls.map((c) => c.body?.text)).toEqual(['Connecting you to our team now.']); // the hand-off message, nothing else
    const failedTicket = (await api(app, alexToken).get(`/tickets/${failed.ticket.id}`).expect(200)).body;
    expect(failedTicket.assigned_to_ai).toBe(false);
    expect(failedTicket.assignee_member_id).toBeTruthy();

    const db = await adminDb();
    try {
      const notif = (
        await db.query(`SELECT type, recipient_member_id FROM notifications WHERE ticket_id = $1 AND type = 'assigned'`, [
          failed.ticket.id,
        ])
      ).rows;
      expect(notif).toHaveLength(1);
      expect(notif[0].recipient_member_id).toBe(failedTicket.assignee_member_id);
    } finally {
      await db.end();
    }

    const notes = await failureNotes(failed.ticket.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      kind: 'activity',
      content: 'The AI could not reply, so a person has this chat now. Why: A technical error stopped the AI (AI service returned HTTP 500).',
    });
    const failedRuns = (await api(app, alexToken).get(`/captain/runs?ticket_id=${failed.ticket.id}`).expect(200)).body;
    expect(failedRuns[0]).toMatchObject({ outcome: 'error' });
  });

  it('a step took too long: a person takes the chat at once (replies are not reviewed here); Retry tries again and gives the chat back to the AI when it works', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;
    const slow = (body: any) => ({
      payload: {
        run_id: body.run_id,
        outcome: 'error',
        text: 'Handing over.',
        confidence: 0,
        intent: 'order_status',
        sentiment: 'neutral',
        sources: [],
        guard: { input: 'ok', output: 'ok' },
        error: 'Looking up the order took longer than 10 seconds.',
        tools_used: [{ name: 'find_order', ok: false, output: "Tool 'find_order' timed out after 10.0s." }],
        usage: { model: 'mock-chat', input_tokens: 40, output_tokens: 0, latency_ms: 10_000 },
      },
    });
    fakeAi.setHandler(slow);
    const res = await sendCustomerMessage(aiInboxId, 'e2e-src-slow', 'E2E Where is order #1001?');
    if (res.duplicate) throw new Error('unexpected duplicate');
    const ticketId = res.ticket.id;

    const handed = (await api(app, alexToken).get(`/tickets/${ticketId}`).expect(200)).body;
    expect(handed).toMatchObject({ assigned_to_ai: false });
    expect(handed.assignee_member_id).toBeTruthy();
    expect(handed.ticket_labels.map((l: any) => l.labels.title)).toContain('escalated');
    expect(fakeProvider.calls.map((c) => c.body?.text)).toEqual(['Connecting you to our team now.']);
    expect((await failureNotes(ticketId))[0].content).toBe(
      'The AI could not reply, so a person has this chat now. Why: Looking up the order took longer than 10 seconds.',
    );

    // Retry, and it fails again: a new note; the chat stays with the same person; the customer gets nothing more
    fakeProvider.calls.length = 0;
    const again = (await api(app, alexToken).post(`/captain/retry/${ticketId}`, {}).expect(201)).body;
    expect(again).toEqual({ outcome: 'error', message: 'The AI failed again, so the chat stays with the team. The new note says why.' });
    expect(fakeProvider.calls).toHaveLength(0);
    expect(await failureNotes(ticketId)).toHaveLength(2);
    expect((await api(app, alexToken).get(`/tickets/${ticketId}`).expect(200)).body.assignee_member_id).toBe(handed.assignee_member_id);

    // Retry, and it works: the answer goes out, and the chat belongs to the AI again (as before it failed)
    fakeAi.requests.length = 0;
    fakeAi.setHandler((body) => ({ payload: { ...slow(body).payload, outcome: 'replied', text: 'Your order #1001 is on the way!', error: null, tools_used: [] } }));
    const worked = (await api(app, alexToken).post(`/captain/retry/${ticketId}`, {}).expect(201)).body;
    expect(worked).toEqual({ outcome: 'replied', message: 'Retry worked. The AI is answering this chat again.' });
    expect(fakeAi.requests[0].body.history.filter((h: any) => h.from === 'customer').at(-1).text).toBe('E2E Where is order #1001?'); // the AI answers the customer's last message
    expect(fakeProvider.calls.map((c) => c.body?.text)).toEqual(['Your order #1001 is on the way!']);
    const back = (await api(app, alexToken).get(`/tickets/${ticketId}`).expect(200)).body;
    expect(back).toMatchObject({ assigned_to_ai: true, assignee_member_id: null });
    expect(back.ticket_labels.map((l: any) => l.labels.title)).not.toContain('escalated');
    const runs = (await api(app, alexToken).get(`/captain/runs?ticket_id=${ticketId}`).expect(200)).body;
    expect(runs.map((r: any) => r.outcome)).toEqual(['replied', 'error', 'error']); // newest first: every try is in the log

    // A chat with no customer message has nothing to retry
    const empty = (await api(app, alexToken).post('/tickets', { inbox_id: aiInboxId, subject: 'E2E nothing to retry' }).expect(201)).body;
    await api(app, alexToken).post(`/captain/retry/${empty.id}`, {}).expect(400);
  });

  it('puts the AI label and priority on the ticket: only a raise, no label twice, an activity line, nothing when the AI has no triage', async () => {
    env.aiServiceUrl = fakeAi.url;
    env.captainMonthlyTokenBudget = 0;
    const answer = (triage: object | null) => (body: any) => ({
      payload: {
        run_id: body.run_id,
        outcome: 'replied',
        text: 'Maafi chahta hoon, hum is ko dekhte hain.',
        confidence: 0.9,
        intent: 'general_faq',
        sentiment: 'negative',
        sources: [],
        tools_used: [],
        guard: { input: 'ok', output: 'ok' },
        usage: { model: 'mock-chat', input_tokens: 10, output_tokens: 10, latency_ms: 5 },
        triage,
      },
    });
    const view = async (id: string) => (await api(app, alexToken).get(`/tickets/${id}`).expect(200)).body;
    const labelsOf = (ticket: any) => ticket.ticket_labels.map((l: any) => l.labels.title);

    // 1. a damaged item in Roman Urdu: the label and priority "high"
    fakeAi.setHandler(answer({ language: 'roman_ur', topic: 'damaged_item', label: 'damaged-item', priority: 'high', source: 'rules' }));
    const first = await sendCustomerMessage(aiInboxId, 'e2e-src-triage', 'E2E item toota hua aya hai');
    if (first.duplicate) throw new Error('unexpected duplicate');
    let ticket = await view(first.ticket.id);
    expect(ticket.priority).toBe('high');
    expect(labelsOf(ticket)).toContain('damaged-item');
    const messages = (await api(app, alexToken).get(`/tickets/${first.ticket.id}/messages`).expect(200)).body;
    const lines = messages.filter((m: any) => m.kind === 'activity').map((m: any) => m.content);
    expect(lines).toContain('E2E Captain Helper added the label "damaged-item" and raised the priority to high');

    // 2. a person makes it urgent. The AI says high again, with the same label: nothing is lowered and the label is not added twice
    await api(app, alexToken).patch(`/tickets/${first.ticket.id}`, { priority: 'urgent' }).expect(200);
    await sendCustomerMessage(aiInboxId, 'e2e-src-triage', 'E2E dobara, item toota hua hai');
    ticket = await view(first.ticket.id);
    expect(ticket.priority).toBe('urgent');
    expect(labelsOf(ticket).filter((t: string) => t === 'damaged-item')).toHaveLength(1);

    // 3. "low" from the AI never changes a ticket, and an answer without triage works as before
    fakeAi.setHandler(answer({ language: 'en', topic: null, label: null, priority: 'low', source: 'rules' }));
    await sendCustomerMessage(aiInboxId, 'e2e-src-triage', 'E2E thank you');
    fakeAi.setHandler(answer(null));
    await sendCustomerMessage(aiInboxId, 'e2e-src-triage', 'E2E one more question');
    ticket = await view(first.ticket.id);
    expect(ticket.priority).toBe('urgent');
  });

  it('gives a priority to a chat the AI does not answer: low only on a new ticket, only raised after that, and high after 3 messages with no answer', async () => {
    env.aiServiceUrl = fakeAi.url;
    const view = async (id: string) => (await api(app, alexToken).get(`/tickets/${id}`).expect(200)).body;
    const activities = async (id: string) =>
      (await api(app, alexToken).get(`/tickets/${id}/messages`).expect(200)).body.filter((m: any) => m.kind === 'activity').map((m: any) => m.content);
    fakeAi.setPriorityHandler((body) => ({
      payload: { priority: /do baar/.test(body.text) ? 'urgent' : /hello/.test(body.text) ? 'low' : 'normal', topic: null, label: null, source: 'rules' },
    }));

    // 1. No AI on this inbox. A first message that is only a greeting makes the new ticket low
    const hello = await sendCustomerMessage(noAiInboxId, 'e2e-src-prio', 'E2E hello');
    if (hello.duplicate) throw new Error('unexpected duplicate');
    expect(fakeAi.requests).toHaveLength(0); // the AI was not asked to answer
    expect(fakeAi.priorityRequests.map((r) => r.body.text)).toEqual(['E2E hello']);
    expect(fakeAi.priorityRequests[0].headers['x-service-token']).toBe(env.serviceToken);
    expect((await view(hello.ticket.id)).priority).toBe('low');
    expect(await activities(hello.ticket.id)).toContain('Synexa Desk set the priority to low');

    // 2. A real question raises it again, money taken twice makes it urgent, and a later greeting lowers nothing
    await sendCustomerMessage(noAiInboxId, 'e2e-src-prio', 'E2E where is my order');
    expect((await view(hello.ticket.id)).priority).toBe('normal');
    await sendCustomerMessage(noAiInboxId, 'e2e-src-prio', 'E2E paise do baar kat gaye');
    await sendCustomerMessage(noAiInboxId, 'e2e-src-prio', 'E2E hello again');
    expect((await view(hello.ticket.id)).priority).toBe('urgent');

    // 3. Three messages and no answer from us: high, with a line that says why
    const one = await sendCustomerMessage(noAiInboxId, 'e2e-src-wait', 'E2E question one');
    if (one.duplicate) throw new Error('unexpected duplicate');
    await sendCustomerMessage(noAiInboxId, 'e2e-src-wait', 'E2E question two');
    expect((await view(one.ticket.id)).priority).toBe('normal');
    await sendCustomerMessage(noAiInboxId, 'e2e-src-wait', 'E2E question three');
    expect((await view(one.ticket.id)).priority).toBe('high');
    expect(await activities(one.ticket.id)).toContain('Synexa Desk raised the priority to high: the customer wrote 3 times without an answer');
  });
});
