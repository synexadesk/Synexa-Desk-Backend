import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { InboundService } from '../src/modules/channels/inbound.service';
import { MailService } from '../src/modules/mail/mail.service';
import { SlaClockService } from '../src/modules/sla/sla-clock.service';
import { adminDb, api, cleanUp, startApp, TEST_AGENT } from './helpers';

// Part F: reports, counted from real tickets in a fresh store (so the numbers are exact)
describe('Reports', () => {
  let app: INestApplication;
  let boss: ReturnType<typeof api>;
  let bossToken: string;
  let storeId: string;
  let inboxId: string;
  let solvedTicket: any;
  let waitingTicket: any;
  const http = () => request(app.getHttpServer());
  // Today in the store's time zone (the default: Asia/Karachi)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
  const daysAgo = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(Date.now() - n * 86_400_000));

  beforeAll(async () => {
    app = await startApp();
    const session = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
      .send({ name: 'E2E Report Boss', email: 'e2e-report-boss@example.com', password: 'password123', store_name: 'E2E Report Store' }).expect(201)).body;
    storeId = session.stores[0].tenant_id;
    bossToken = session.access_token;
    boss = api(app, bossToken, storeId);
    inboxId = (await boss.post('/inboxes', { name: 'E2E Report Web', channel_type: 'web', auto_assign: false, csat_enabled: true }).expect(201)).body.id;

    // Two customers write; the first gets a reply and is solved (→ CSAT survey) and rates it 4
    const write = (who: string) =>
      app.get(InboundService).receive({ inboxId, tenantId: storeId }, { sourceId: `e2e-report-${who}`, name: `E2E ${who}`, text: `E2E question from ${who}` }) as Promise<any>;
    solvedTicket = (await write('first')).ticket;
    waitingTicket = (await write('second')).ticket;
    await boss.post(`/tickets/${solvedTicket.id}/messages`, { kind: 'outgoing', content: 'Here is your answer' }).expect(201);
    await boss.patch(`/tickets/${solvedTicket.id}`, { status: 'solved' }).expect(200);
    const db = await adminDb();
    const survey = (await db.query(`SELECT content FROM messages WHERE ticket_id = $1 AND content_attributes->>'type' = 'csat_survey'`, [solvedTicket.id])).rows[0];
    await db.end();
    await http().post(`/csat/${survey.content.match(/\/survey\/(\S+)/)[1]}`).send({ rating: 4, comment: 'Quick' }).expect(200);

    // The second ticket gets an SLA policy; its first reply is late
    const policy = (await boss.post('/sla-policies', { name: 'E2E Report SLA', first_response_minutes: 30, resolution_minutes: 60 }).expect(201)).body;
    await boss.patch(`/tickets/${waitingTicket.id}`, { sla_policy_id: policy.id }).expect(200);
    const db2 = await adminDb();
    await db2.query(`UPDATE sla_events SET due_at = now() - interval '1 minute' WHERE ticket_id = $1 AND target = 'first_response'`, [waitingTicket.id]);
    await db2.end();
    await app.get(SlaClockService).markMissed();
  }, 180_000);
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('only administrators, or roles with "See reports"', async () => {
    const agent = (await boss.post('/agents', { name: 'E2E Report Agent', email: 'e2e-report-agent@example.com' }).expect(201)).body;
    const mail = [...app.get(MailService).recent].reverse().find((m) => m.to === 'e2e-report-agent@example.com')!;
    const agentToken = (await http().post('/auth/accept-invite').set('user-agent', TEST_AGENT)
      .send({ token: mail.text.match(/token=([\w-]+)/)![1], password: 'password123' }).expect(200)).body.access_token;
    const asAgent = api(app, agentToken, storeId);

    await asAgent.get('/reports/overview').expect(403);
    const role = (await boss.post('/custom-roles', { name: 'E2E Report Reader', permissions: ['report_manage'] }).expect(201)).body;
    await boss.patch(`/agents/${agent.id}`, { custom_role_id: role.id }).expect(200);
    await asAgent.get('/reports/overview').expect(200);
    await boss.get('/reports/conversations?from=yesterday&to=today').expect(400); // days like 2026-12-01
  });

  it('overview: right now', async () => {
    const overview = (await boss.get('/reports/overview').expect(200)).body;
    expect(overview).toMatchObject({ open: 1, unattended: 1, unassigned: 1, pending: 0, open_with_ai: 0 });
    expect(overview.agents.total).toBe(2);
    expect(overview.heatmap.reduce((sum: number, h: any) => sum + h.tickets, 0)).toBe(2);
  });

  it('conversations: totals and one point per day (or week)', async () => {
    const daily = (await boss.get(`/reports/conversations?from=${today}&to=${today}`).expect(200)).body;
    expect(daily.totals).toMatchObject({ tickets: 2, incoming: 2, outgoing: 1, resolved: 1 }); // the CSAT link is not an agent reply
    expect(daily.totals.first_response).toBeGreaterThanOrEqual(0);
    expect(daily.series).toEqual([expect.objectContaining({ bucket: today, tickets: 2, resolved: 1 })]);

    const weekly = (await boss.get(`/reports/conversations?from=${daysAgo(20)}&to=${today}&group_by=week`).expect(200)).body;
    expect(weekly.series.length).toBeGreaterThanOrEqual(3);
    expect(weekly.series.reduce((sum: number, p: any) => sum + p.tickets, 0)).toBe(2);
    expect((await boss.get(`/reports/conversations?from=${daysAgo(9)}&to=${daysAgo(8)}`).expect(200)).body.totals.tickets).toBe(0);
  });

  it('breakdown: one row per inbox / agent', async () => {
    const byInbox = (await boss.get(`/reports/breakdown?by=inbox&from=${today}&to=${today}`).expect(200)).body;
    expect(byInbox).toEqual([expect.objectContaining({ name: 'E2E Report Web', tickets: 2, resolved: 1 })]);
    const byAgent = (await boss.get(`/reports/breakdown?by=agent&from=${today}&to=${today}`).expect(200)).body;
    expect(byAgent.map((r: any) => r.name)).toEqual(['E2E Report Agent', 'E2E Report Boss']);
  });

  it('csat: average, satisfaction and response rate', async () => {
    const csat = (await boss.get(`/reports/csat?from=${today}&to=${today}`).expect(200)).body;
    expect(csat).toMatchObject({ responses: 1, surveys_sent: 1, response_rate: 100, average: 4, satisfaction: 100 });
    expect(csat.ratings.find((r: any) => r.rating === 4).count).toBe(1);
    expect(csat.latest[0]).toMatchObject({ ticket_number: solvedTicket.number, contact_name: 'E2E first', rating: 4, comment: 'Quick' });
  });

  it('sla: met / missed per policy', async () => {
    const sla = (await boss.get(`/reports/sla?from=${today}&to=${daysAgo(-1)}`).expect(200)).body;
    expect(sla).toMatchObject({ total: 2, met: 0, missed: 1, waiting: 1, hit_rate: 0 });
    expect(sla.per_policy).toEqual([expect.objectContaining({ name: 'E2E Report SLA', missed: 1 })]);
    expect(sla.missed_list[0]).toMatchObject({ ticket_number: waitingTicket.number, target: 'first_response' });
  });

  it('kpis: 15 numbers, AI accuracy from the audit labels, spam is not counted', async () => {
    const range = `from=${today}&to=${daysAgo(-1)}`;
    const label = async (title: string) => (await boss.post('/labels', { title }).expect(201)).body.id as string;
    const [ok, wrong, missed, spam] = [await label('ai-audit-ok'), await label('ai-audit-wrong'), await label('missed-escalation'), await label('spam')];
    await boss.put(`/tickets/${solvedTicket.id}/labels`, { label_ids: [ok] }).expect(200);
    await boss.put(`/tickets/${waitingTicket.id}/labels`, { label_ids: [wrong, missed] }).expect(200);

    // A spam ticket is not counted anywhere
    const junk = (await app.get(InboundService).receive({ inboxId, tenantId: storeId }, { sourceId: 'e2e-report-spam', name: 'E2E spammer', text: 'cheap pills' }) as any).ticket;
    await boss.put(`/tickets/${junk.id}/labels`, { label_ids: [spam] }).expect(200);

    const kpis = (await boss.get(`/reports/kpis?${range}`).expect(200)).body;
    expect(kpis.operations).toHaveLength(11);
    expect(kpis.head_of_cs).toHaveLength(4);
    const value = (key: string) => [...kpis.operations, ...kpis.head_of_cs].find((k: any) => k.key === key).value;

    expect(value('new_tickets')).toBe(2);
    expect(value('solved_tickets')).toBe(1);
    expect(value('first_response')).not.toBeNull();
    expect(value('resolution')).not.toBeNull();
    expect(value('ai_first_response')).toBeNull(); // the AI answered nothing here
    expect(value('sla_missed')).toBe(1);
    expect(value('ai_resolution')).toBe(0);
    expect(value('handoff')).toBe(0);
    expect(value('backlog')).toBe(1); // the waiting ticket (the spam one is not counted)
    expect(value('csat')).toBe(4);
    expect(value('ai_accuracy')).toBe(50); // 1 ok, 1 wrong
    expect(value('missed_escalation')).toBe(1);
    expect(value('artelo_defect')).toBe(0);

    await boss.get('/reports/kpis?from=today&to=today').expect(400);
  });
});
