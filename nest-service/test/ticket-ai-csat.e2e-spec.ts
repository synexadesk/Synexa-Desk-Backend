import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { surveyEmailHtml, surveyText } from '../src/modules/csat/csat-email';
import { ABC, adminDb, ALEX_MEMBER, api, cleanUp, login, startApp } from './helpers';

// The AI on / off button, the "Send CSAT" button and the automatic labels
describe('AI button, CSAT button and automatic labels', () => {
  let app: INestApplication;
  let alex: string;
  let inbox: { id: string; channel_key: string };
  let assistantId: string;
  const http = () => request(app.getHttpServer());
  const labels = async (ticketId: string): Promise<string[]> =>
    (await api(app, alex).get(`/tickets/${ticketId}`).expect(200)).body.ticket_labels.map((l: any) => l.labels.title);

  // A website customer writes → a ticket
  const newTicket = async (text: string) => {
    const visitor = (await http().post('/widget/sessions').send({ token: inbox.channel_key, name: 'E2E Button Visitor' }).expect(201)).body.visitor_token;
    const sent = await http().post('/widget/messages').set('x-visitor-token', visitor).send({ token: inbox.channel_key, content: text, new_chat: true }).expect(201);
    return sent.body.ticket_id as string;
  };

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Buttons Web', channel_type: 'web' }).expect(201)).body;
  });
  afterAll(async () => {
    await app.close();
    const db = await adminDb();
    try {
      await db.query(`DELETE FROM captain_assistants WHERE name = 'E2E Button Helper'`);
    } finally {
      await db.end();
    }
    await cleanUp();
  });

  it('AI on / off: needs an assistant on the inbox, changes only this chat, and leaves a note', async () => {
    const ticketId = await newTicket('E2E button chat');
    await api(app, alex).patch(`/tickets/${ticketId}/ai`, { enabled: 'yes' }).expect(400); // not a boolean
    await api(app, alex).patch(`/tickets/${ticketId}/ai`, { enabled: true }).expect(400); // no assistant on this inbox yet

    const db = await adminDb();
    try {
      assistantId = (
        await db.query(
          `INSERT INTO captain_assistants (tenant_id, name, instructions, review_enabled, reviewer_member_id, handoff_message, resolution_message)
           VALUES ($1, 'E2E Button Helper', 'Be polite.', false, $2, 'Handing over.', 'Done.') RETURNING id`,
          [ABC, ALEX_MEMBER],
        )
      ).rows[0].id;
      await db.query(`UPDATE inboxes SET assistant_id = $1 WHERE id = $2`, [assistantId, inbox.id]);
    } finally {
      await db.end();
    }

    // The agent takes the chat, then switches the AI on: the ticket now belongs to Captain, not to the agent
    await api(app, alex).patch(`/tickets/${ticketId}`, { assignee_member_id: ALEX_MEMBER }).expect(200);
    const on = (await api(app, alex).patch(`/tickets/${ticketId}/ai`, { enabled: true }).expect(200)).body;
    expect(on).toMatchObject({ assigned_to_ai: true, assignee_member_id: null });

    const off = (await api(app, alex).patch(`/tickets/${ticketId}/ai`, { enabled: false }).expect(200)).body;
    expect(off.assigned_to_ai).toBe(false);

    const notes = (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body.filter((m: any) => m.kind === 'activity').map((m: any) => m.content);
    expect(notes.some((n: string) => n.includes('turned the AI on'))).toBe(true);
    expect(notes.some((n: string) => n.includes('turned the AI off'))).toBe(true);

    // Another chat is not touched: a new chat in an inbox with an assistant starts with the AI on, even though it was switched off on the first chat
    const other = await newTicket('E2E other chat');
    expect((await api(app, alex).get(`/tickets/${other}`).expect(200)).body.assigned_to_ai).toBe(true);
    expect((await api(app, alex).get(`/tickets/${ticketId}`).expect(200)).body.assigned_to_ai).toBe(false); // the first chat stays off
  });

  it('"resolved" label follows the status; "Send CSAT" sends the survey once and labels the ticket', async () => {
    const ticketId = await newTicket('E2E csat chat');
    expect(await labels(ticketId)).not.toContain('resolved');

    await api(app, alex).patch(`/tickets/${ticketId}`, { status: 'solved' }).expect(200);
    expect(await labels(ticketId)).toContain('resolved');
    await api(app, alex).patch(`/tickets/${ticketId}`, { status: 'open' }).expect(200);
    expect(await labels(ticketId)).not.toContain('resolved'); // reopened: the label is gone

    // The inbox has CSAT turned off, but the agent presses the button
    await api(app, alex).post(`/tickets/${ticketId}/csat`).expect(201);
    const survey = (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body.find((m: any) => m.content_attributes?.type === 'csat_survey');
    expect(survey.content).toContain('⭐⭐⭐⭐⭐');
    expect(survey.content).toMatch(/\/survey\/[0-9a-f-]+\.[0-9a-f-]+\.[0-9a-f]+/);
    expect(await labels(ticketId)).toContain('csat-sent');

    await api(app, alex).post(`/tickets/${ticketId}/csat`).expect(409); // once per ticket
  });

  it('the survey email has five clickable stars, other channels get the stars and the link', () => {
    const link = 'https://app.example.com/survey/abc';
    const html = surveyEmailHtml('How did we do? <b>x</b>', link);
    for (const n of [1, 2, 3, 4, 5]) expect(html).toContain(`href="${link}?rating=${n}"`);
    expect(html).toContain('How did we do? &lt;b&gt;x&lt;/b&gt;'); // text from the store can not inject html
    expect(surveyText('How did we do?', link)).toBe(`How did we do?\n⭐⭐⭐⭐⭐\n${link}`);
  });
});
