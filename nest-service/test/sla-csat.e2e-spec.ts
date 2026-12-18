import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addWorkingMinutes } from '../src/common/business-hours';
import { InboundService } from '../src/modules/channels/inbound.service';
import { SlaClockService } from '../src/modules/sla/sla-clock.service';
import { AutoResolveService } from '../src/modules/tickets/auto-resolve.service';
import { ABC, ABC_INBOX, adminDb, api, cleanUp, login, startApp, TEST_AGENT } from './helpers';

// Part C: SLA clocks, auto-resolve, CSAT surveys and searching inside messages.
// Auto-resolve and CSAT use a fresh test store, so the demo stores are never touched.
describe('SLA, auto-resolve, CSAT and message search', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  const http = () => request(app.getHttpServer());
  const query = async (sql: string, values: unknown[] = []) => {
    const db = await adminDb();
    try {
      return (await db.query(sql, values)).rows;
    } finally {
      await db.end();
    }
  };

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('business hours: 60 working minutes from Friday 17:30 → Monday 09:30', () => {
    const at = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00Z`); // how Postgres "time" values arrive
    const weekdays = [1, 2, 3, 4, 5].map((day) => ({ tenant_id: '', inbox_id: '', day_of_week: day, is_open: true, opens_at: at('09:00'), closes_at: at('18:00') }));
    const inbox = { business_hours_enabled: true, timezone: 'Asia/Karachi', inbox_business_hours: weekdays };
    const friday = new Date('2026-12-04T12:30:00Z'); // 17:30 in Karachi (UTC+5)
    expect(addWorkingMinutes(inbox, friday, 60).toISOString()).toBe('2026-12-07T04:30:00.000Z'); // Monday 09:30 Karachi
    expect(addWorkingMinutes({ ...inbox, business_hours_enabled: false }, friday, 60).toISOString()).toBe('2026-12-04T13:30:00.000Z');
  });

  it('SLA policies: administrators only, and the times must make sense', async () => {
    await api(app, ali).post('/sla-policies', { name: 'E2E Nope', first_response_minutes: 30, resolution_minutes: 60 }).expect(403);
    await api(app, alex).post('/sla-policies', { name: 'E2E Wrong', first_response_minutes: 60, resolution_minutes: 30 }).expect(400);
    const policy = (await api(app, alex).post('/sla-policies', { name: 'E2E Check', first_response_minutes: 30, resolution_minutes: 60 }).expect(201)).body;
    await api(app, alex).patch(`/sla-policies/${policy.id}`, { resolution_minutes: 10 }).expect(400); // less than the first response
    expect((await api(app, alex).patch(`/sla-policies/${policy.id}`, { resolution_minutes: 90 }).expect(200)).body.resolution_minutes).toBe(90);
    expect((await api(app, ali).get('/sla-policies').expect(200)).body.some((p: any) => p.id === policy.id)).toBe(true);
    await api(app, alex).delete(`/sla-policies/${policy.id}`).expect(200);
  });

  it('a ticket\'s SLA clock: first reply met, next reply missed (+ notification), resolution met', async () => {
    const policy = (await api(app, alex).post('/sla-policies', { name: 'E2E Fast', first_response_minutes: 30, next_response_minutes: 60, resolution_minutes: 120 }).expect(201)).body;
    const inbound = app.get(InboundService);
    const customer = { sourceId: `e2e-sla-${Date.now()}`, name: 'E2E SLA Customer' };
    const { ticket } = (await inbound.receive({ inboxId: ABC_INBOX, tenantId: ABC }, { ...customer, text: 'E2E SLA hello' })) as any;

    // The policy sets the due times from the ticket's start
    const withSla = (await api(app, alex).patch(`/tickets/${ticket.id}`, { sla_policy_id: policy.id }).expect(200)).body;
    const start = new Date(withSla.created_at).getTime();
    expect(new Date(withSla.first_response_due_at).getTime()).toBe(start + 30 * 60_000);
    expect(new Date(withSla.resolution_due_at).getTime()).toBe(start + 120 * 60_000);
    expect(withSla.sla_policies.name).toBe('E2E Fast');

    // An agent replies → first reply met, its clock is gone
    await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'outgoing', content: 'Looking into it' }).expect(201);
    expect((await api(app, alex).get(`/tickets/${ticket.id}`)).body.first_response_due_at).toBeNull();

    // The customer writes again → the next reply is due in 60 minutes
    await inbound.receive({ inboxId: ABC_INBOX, tenantId: ABC }, { ...customer, text: 'Any news?' });
    const waiting = (await api(app, alex).get(`/tickets/${ticket.id}`)).body;
    expect(new Date(waiting.next_response_due_at).getTime()).toBeGreaterThan(Date.now() + 55 * 60_000);

    // Pretend an hour passed: the timer marks it missed and tells the ticket's agent (or the admins)
    await query(`UPDATE sla_events SET due_at = now() - interval '1 minute' WHERE ticket_id = $1 AND target = 'next_response'`, [ticket.id]);
    await app.get(SlaClockService).markMissed();
    const events = await query(`SELECT target, met_at IS NOT NULL AS met, missed_at IS NOT NULL AS missed FROM sla_events WHERE ticket_id = $1 ORDER BY target`, [ticket.id]);
    expect(events).toEqual([
      { target: 'first_response', met: true, missed: false },
      { target: 'next_response', met: false, missed: true },
      { target: 'resolution', met: false, missed: false },
    ]);
    const late = await query(`SELECT body FROM notifications WHERE ticket_id = $1 AND type = 'sla_missed'`, [ticket.id]);
    expect(late.length).toBeGreaterThan(0);
    expect(late[0].body).toContain('next reply is late');

    // Solved → resolution met
    await api(app, alex).patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(200);
    const resolution = await query(`SELECT met_at FROM sla_events WHERE ticket_id = $1 AND target = 'resolution'`, [ticket.id]);
    expect(resolution[0].met_at).not.toBeNull();

    // Another store's policy can't be used
    await api(app, alex).patch(`/tickets/${ticket.id}`, { sla_policy_id: '00000000-0000-0000-0000-000000000000' }).expect(400);
  }, 150_000); // two customer messages, replies and the timer: many database trips

  it('search finds words inside the messages', async () => {
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Search me' }).expect(201)).body;
    await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'note', content: 'The zebracorn parcel is in Lahore' }).expect(201);
    const found = (await api(app, alex).get('/tickets?search=Zebracorn').expect(200)).body.data;
    expect(found.map((t: any) => t.id)).toEqual([ticket.id]);
    expect((await api(app, alex).get('/tickets?search=nothing-like-this-anywhere').expect(200)).body.data).toHaveLength(0);
  });

  describe('in a fresh store', () => {
    let owner: ReturnType<typeof api>;
    let storeId: string;
    let inboxId: string;
    const inbound = () => app.get(InboundService);
    const messagesOf = (ticketId: string) => query(`SELECT kind, content, content_attributes FROM messages WHERE ticket_id = $1 ORDER BY created_at`, [ticketId]);
    const surveyToken = async (ticketId: string) => {
      const survey = (await messagesOf(ticketId)).find((m) => m.content_attributes.type === 'csat_survey');
      return survey?.content.match(/\/survey\/(\S+)/)?.[1] as string;
    };

    beforeAll(async () => {
      const session = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
        .send({ name: 'E2E Owner', email: 'e2e-owner@example.com', password: 'password123', store_name: 'E2E Quiet Store' }).expect(201)).body;
      storeId = session.stores[0].tenant_id;
      owner = api(app, session.access_token, storeId);
      await owner.patch('/account', { auto_resolve_days: 2, auto_resolve_message: 'E2E We are closing this chat' }).expect(200);
      inboxId = (await owner.post('/inboxes', { name: 'E2E Web', channel_type: 'web', csat_enabled: true, csat_message: 'E2E Rate us' }).expect(201)).body.id;
    });

    // A customer writes on the website chat and the owner answers
    const answeredTicket = async (who: string) => {
      const { ticket } = (await inbound().receive({ inboxId, tenantId: storeId }, { sourceId: `e2e-${who}`, name: `E2E ${who}`, text: `E2E question from ${who}` })) as any;
      await owner.post(`/tickets/${ticket.id}/messages`, { kind: 'outgoing', content: 'Here you go' }).expect(201);
      return ticket;
    };

    it('auto-resolve: quiet for 2 days → solved, with the message and the CSAT survey', async () => {
      const quiet = await answeredTicket('quiet');
      const fresh = await answeredTicket('fresh');
      await query(`UPDATE tickets SET last_activity_at = now() - interval '3 days' WHERE id = $1`, [quiet.id]);

      await app.get(AutoResolveService).run();
      expect((await owner.get(`/tickets/${quiet.id}`)).body.status).toBe('solved');
      expect((await owner.get(`/tickets/${fresh.id}`)).body.status).toBe('open'); // still active

      const messages = await messagesOf(quiet.id);
      expect(messages.some((m) => m.kind === 'activity' && m.content.includes('Solved automatically: no activity for 2 days'))).toBe(true);
      expect(messages.some((m) => m.kind === 'outgoing' && m.content === 'E2E We are closing this chat')).toBe(true);
      expect(await surveyToken(quiet.id)).toBeDefined();
    });

    it('CSAT: solving sends the survey once; the customer rates on the public page', async () => {
      const ticket = await answeredTicket('rater');
      await owner.patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(200);
      await owner.patch(`/tickets/${ticket.id}`, { status: 'open' }).expect(200);
      await owner.patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(200);
      const surveys = (await messagesOf(ticket.id)).filter((m) => m.content_attributes.type === 'csat_survey');
      expect(surveys).toHaveLength(1);
      expect(surveys[0].content).toContain('E2E Rate us');

      const token = await surveyToken(ticket.id);
      const page = (await http().get(`/csat/${token}`).expect(200)).body;
      expect(page).toEqual({ store_name: 'E2E Quiet Store', ticket_number: ticket.number, display_type: 'emoji', message: 'E2E Rate us', rating: null, comment: null });

      await http().post(`/csat/${token}`).send({ rating: 6 }).expect(400);
      await http().post(`/csat/${token}`).send({ rating: 4, comment: 'Quick help' }).expect(200);
      await http().post(`/csat/${token}`).send({ rating: 5 }).expect(200); // changing the answer
      expect((await http().get(`/csat/${token}`)).body.rating).toBe(5);
      const saved = await query(`SELECT rating FROM csat_responses WHERE ticket_id = $1`, [ticket.id]);
      expect(saved).toEqual([{ rating: 5 }]);

      // A changed link doesn't work
      const forged = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
      await http().get(`/csat/${forged}`).expect(404);
      await http().get(`/csat/${ABC}.${ticket.id}.${token.split('.')[2]}`).expect(404); // another store's id
    });
  });
});
