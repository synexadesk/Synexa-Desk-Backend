import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ABC, adminDb, ALEX_MEMBER, api, cleanUp, login, startApp } from './helpers';

// Conversation colours: whose turn is it? (red / amber / teal / white) and the three counters
describe('Conversation colours and counters', () => {
  let app: INestApplication;
  let alex: string;
  let inbox: { id: string; channel_key: string };
  let visitor: string;
  const http = () => request(app.getHttpServer());

  const stateOf = async (ticketId: string) => (await api(app, alex).get(`/tickets/${ticketId}`).expect(200)).body.reply_state;
  const counters = async () => (await api(app, alex).get('/tickets/counters').expect(200)).body as { needs_reply: number; awaiting: number; resolved_today: number };
  const customerWrites = (text: string, ticketId?: string) =>
    http().post('/widget/messages').set('x-visitor-token', visitor).send({ token: inbox.channel_key, content: text, ...(ticketId ? { ticket_id: ticketId } : { new_chat: true }) }).expect(201);

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Colours Web', channel_type: 'web', auto_assign: false }).expect(201)).body;
    visitor = (await http().post('/widget/sessions').send({ token: inbox.channel_key, name: 'E2E Colours Visitor' }).expect(201)).body.visitor_token;
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('white → red → amber → teal as the conversation goes, and the counters follow', async () => {
    const start = await counters();
    const ticketId = (await customerWrites('E2E colours: where is my order?')).body.ticket_id as string;
    expect(await stateOf(ticketId)).toBe('ai_pending'); // the customer wrote, nobody (AI) answered, nobody owns it

    await api(app, alex).patch(`/tickets/${ticketId}`, { assignee_member_id: ALEX_MEMBER }).expect(200);
    expect(await stateOf(ticketId)).toBe('needs_reply'); // given to the team, the last message is the customer's
    expect((await counters()).needs_reply).toBe(start.needs_reply + 1);

    // A private note and the CSAT survey are not public messages: still the team's turn
    await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'note', content: 'only for us' }).expect(201);
    await api(app, alex).post(`/tickets/${ticketId}/csat`).expect(201);
    expect(await stateOf(ticketId)).toBe('needs_reply');

    await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'It ships today.' }).expect(201);
    expect(await stateOf(ticketId)).toBe('awaiting');
    const waiting = await counters();
    expect(waiting.awaiting).toBe(start.awaiting + 1);
    expect(waiting.needs_reply).toBe(start.needs_reply);

    await customerWrites('thanks, one more question', ticketId);
    expect(await stateOf(ticketId)).toBe('needs_reply');

    await api(app, alex).patch(`/tickets/${ticketId}`, { status: 'solved' }).expect(200);
    expect(await stateOf(ticketId)).toBe('resolved');
    expect((await counters()).resolved_today).toBe(start.resolved_today + 1);

    // The list carries the colour too
    const listed = (await api(app, alex).get('/tickets?per_page=100').expect(200)).body.data.find((t: any) => t.id === ticketId);
    expect(listed.reply_state).toBe('resolved');
  });

  it('spam and non-support tickets have no colour and are not counted', async () => {
    const ticketId = (await customerWrites('E2E colours: buy cheap pills')).body.ticket_id as string;
    await api(app, alex).patch(`/tickets/${ticketId}`, { assignee_member_id: ALEX_MEMBER }).expect(200);
    expect(await stateOf(ticketId)).toBe('needs_reply');
    const counted = await counters();

    const labels = (await api(app, alex).get('/labels').expect(200)).body as { id: string; title: string }[];
    const spam = labels.find((l) => l.title === 'spam') ?? (await api(app, alex).post('/labels', { title: 'spam' }).expect(201)).body;
    await api(app, alex).put(`/tickets/${ticketId}/labels`, { label_ids: [spam.id] }).expect(200);

    expect(await stateOf(ticketId)).toBeNull();
    expect((await counters()).needs_reply).toBe(counted.needs_reply - 1);
  });

  it('a handoff text from the AI does not answer the customer: it stays red until a person replies', async () => {
    const ticketId = (await customerWrites('E2E colours: I want a person')).body.ticket_id as string;
    await api(app, alex).patch(`/tickets/${ticketId}`, { assignee_member_id: ALEX_MEMBER }).expect(200);

    const db = await adminDb();
    try {
      await db.query(
        `INSERT INTO messages (tenant_id, ticket_id, kind, sender_type, sender_name, content, delivery_status)
         VALUES ($1, $2, 'outgoing', 'assistant', 'Captain', 'Our team will take it from here.', 'sent')`,
        [ABC, ticketId],
      );
    } finally {
      await db.end();
    }
    expect(await stateOf(ticketId)).toBe('needs_reply');

    await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'Hi, I am here.' }).expect(201);
    expect(await stateOf(ticketId)).toBe('awaiting');
  });
});
