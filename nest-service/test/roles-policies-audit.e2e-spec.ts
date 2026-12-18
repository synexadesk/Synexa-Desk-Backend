import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { InboundService } from '../src/modules/channels/inbound.service';
import { MailService } from '../src/modules/mail/mail.service';
import { ABC_INBOX, ALEX_MEMBER, api, cleanUp, login, startApp, TEST_AGENT } from './helpers';

// Part D (2): custom roles (enforced), assignment policies (used by auto-assign), inbox agents + business hours,
// audit logs and SSO settings. Fresh test agents / a fresh store, so the demo agents never change.
describe('Custom roles, assignment policies, audit logs and SSO', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  const http = () => request(app.getHttpServer());

  // An admin invites someone; they accept → their token and member id
  const newAgent = async (adminToken: string, email: string, store?: string) => {
    const agent = (await api(app, adminToken, store).post('/agents', { name: `E2E ${email}`, email }).expect(201)).body;
    const mail = [...app.get(MailService).recent].reverse().find((m) => m.to === email)!;
    const token = mail.text.match(/token=([\w-]+)/)![1];
    const session = (await http().post('/auth/accept-invite').set('user-agent', TEST_AGENT).send({ token, password: 'password123' }).expect(200)).body;
    return { token: session.access_token as string, memberId: agent.id as string };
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

  it('custom roles: only what the role allows (tickets and contacts)', async () => {
    await api(app, ali).post('/custom-roles', { name: 'E2E Nope', permissions: ['contact_manage'] }).expect(403);
    await api(app, alex).post('/custom-roles', { name: 'E2E Bad', permissions: ['delete_everything'] }).expect(400);
    await api(app, alex).post('/custom-roles', { name: 'E2E Empty', permissions: [] }).expect(400);
    const role = (await api(app, alex).post('/custom-roles', { name: 'E2E Unassigned only', permissions: ['conversation_unassigned_manage'] }).expect(201)).body;

    const limited = await newAgent(alex, 'e2e-limited@example.com');
    await api(app, alex).patch(`/agents/${limited.memberId}`, { custom_role_id: role.id }).expect(200);

    // An inbox with no agents chosen: every agent may see it, so only the custom role limits what they see here
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Roles inbox', channel_type: 'web' }).expect(201)).body;
    const alexs = (await api(app, alex).post('/tickets', { inbox_id: inbox.id, subject: 'E2E Alex own', assignee_member_id: ALEX_MEMBER }).expect(201)).body;
    const open = (await api(app, alex).post('/tickets', { inbox_id: inbox.id, subject: 'E2E Nobody yet' }).expect(201)).body;
    const theirs = (await api(app, alex).post('/tickets', { inbox_id: inbox.id, subject: 'E2E For limited', assignee_member_id: limited.memberId }).expect(201)).body;

    const seen = async () => (await api(app, limited.token).get('/tickets?per_page=100&search=E2E').expect(200)).body.data.map((t: any) => t.subject).sort();
    expect(await seen()).toEqual(['E2E For limited', 'E2E Nobody yet']);
    await api(app, limited.token).get(`/tickets/${alexs.id}`).expect(404);
    await api(app, limited.token).get(`/tickets/${alexs.id}/messages`).expect(404);
    await api(app, limited.token).post(`/tickets/${alexs.id}/messages`, { kind: 'note', content: 'sneaky' }).expect(404);
    await api(app, limited.token).patch(`/tickets/${alexs.id}`, { priority: 'urgent' }).expect(404);
    await api(app, limited.token).get(`/tickets/${open.id}`).expect(200);
    await api(app, limited.token).get('/contacts').expect(403); // no "Manage contacts"

    // A new role takes effect on the next request
    await api(app, alex).patch(`/custom-roles/${role.id}`, { permissions: ['conversation_participating_manage', 'contact_manage'] }).expect(200);
    expect(await seen()).toEqual(['E2E For limited']);
    await api(app, limited.token).get('/contacts').expect(200);
    expect(theirs.id).toBeDefined();

    // Without a custom role: everything again
    await api(app, alex).patch(`/agents/${limited.memberId}`, { custom_role_id: null }).expect(200);
    expect(await seen()).toEqual(['E2E Alex own', 'E2E For limited', 'E2E Nobody yet']);
  });

  it('inbox agents + round-robin policy with a capacity; business hours are saved', async () => {
    const owner = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
      .send({ name: 'E2E Boss', email: 'e2e-boss@example.com', password: 'password123', store_name: 'E2E Busy Store' }).expect(201)).body;
    const store = owner.stores[0].tenant_id;
    const boss = api(app, owner.access_token, store);
    const first = await newAgent(owner.access_token, 'e2e-first@example.com', store);
    const second = await newAgent(owner.access_token, 'e2e-second@example.com', store);
    for (const agent of [first, second]) await api(app, agent.token, store).patch('/agents/me', { availability: 'online' }).expect(200);

    const inbox = (await boss.post('/inboxes', { name: 'E2E Busy Web', channel_type: 'web', auto_assign: true }).expect(201)).body;
    const saved = (await boss.patch(`/inboxes/${inbox.id}`, {
      member_ids: [first.memberId, second.memberId],
      business_hours: [{ day_of_week: 1, is_open: true, opens_at: '09:00', closes_at: '17:30' }, { day_of_week: 0, is_open: false, opens_at: '09:00', closes_at: '18:00' }],
    }).expect(200)).body;
    expect(saved.inbox_members.map((m: any) => m.member_id).sort()).toEqual([first.memberId, second.memberId].sort());
    expect(saved.inbox_business_hours.map((d: any) => [d.day_of_week, d.is_open, d.closes_at.slice(11, 16)])).toEqual([[0, false, '18:00'], [1, true, '17:30']]);
    await boss.patch(`/inboxes/${inbox.id}`, { business_hours: [{ day_of_week: 2, is_open: true, opens_at: '18:00', closes_at: '09:00' }] }).expect(400);

    await boss.post('/assignment-policies', { name: 'E2E Turns', method: 'round_robin', agent_capacity: 2, inbox_ids: [inbox.id] }).expect(201);
    const assigned: (string | null)[] = [];
    for (let i = 1; i <= 5; i++) {
      const { ticket } = (await app.get(InboundService).receive({ inboxId: inbox.id, tenantId: store }, { sourceId: `e2e-busy-${i}`, name: `E2E Busy ${i}`, text: `E2E question ${i}` })) as any;
      assigned.push(ticket.assignee_member_id);
      await new Promise((r) => setTimeout(r, 20)); // different "last ticket" times
    }
    // They take turns (1-2-1-2), and with 2 open tickets each nobody gets the 5th
    expect(assigned[0]).not.toBe(assigned[1]);
    expect(assigned[2]).toBe(assigned[0]);
    expect(assigned[3]).toBe(assigned[1]);
    expect(assigned[4]).toBeNull();
    expect(new Set(assigned.slice(0, 4))).toEqual(new Set([first.memberId, second.memberId]));
  }, 180_000); // a new store, two invites and five customer messages: many database trips

  it('agents see their inboxes only; custom roles are saved from invite and edit; teams auto-assign', async () => {
    const owner = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
      .send({ name: 'E2E Owner', email: 'e2e-owner@example.com', password: 'password123', store_name: 'E2E Scope Store' }).expect(201)).body;
    const store = owner.stores[0].tenant_id;
    const boss = api(app, owner.access_token, store);
    const ownerMember = (await boss.get('/agents').expect(200)).body[0].id;
    const agent = await newAgent(owner.access_token, 'e2e-scoped@example.com', store);
    const asAgent = api(app, agent.token, store);

    // 1. Inboxes: the agent's inbox, someone else's inbox, an inbox with no agents chosen (open to all)
    const own = (await boss.post('/inboxes', { name: 'E2E Own', channel_type: 'web' }).expect(201)).body;
    const other = (await boss.post('/inboxes', { name: 'E2E Other', channel_type: 'web' }).expect(201)).body;
    const open = (await boss.post('/inboxes', { name: 'E2E Open', channel_type: 'web' }).expect(201)).body;
    await boss.patch(`/inboxes/${own.id}`, { member_ids: [agent.memberId] }).expect(200);
    await boss.patch(`/inboxes/${other.id}`, { member_ids: [ownerMember] }).expect(200);
    const ticket = async (inboxId: string, subject: string, assignee?: string) =>
      (await boss.post('/tickets', { inbox_id: inboxId, subject, assignee_member_id: assignee }).expect(201)).body;
    await ticket(own.id, 'E2E in own');
    const hidden = await ticket(other.id, 'E2E in other');
    await ticket(other.id, 'E2E in other, given to them', agent.memberId);
    await ticket(open.id, 'E2E in open');

    const subjects = async (who: typeof boss) => (await who.get('/tickets?per_page=100').expect(200)).body.data.map((t: any) => t.subject).sort();
    expect(await subjects(asAgent)).toEqual(['E2E in open', 'E2E in other, given to them', 'E2E in own']);
    expect(await subjects(boss)).toHaveLength(4); // administrators see every inbox
    await asAgent.get(`/tickets/${hidden.id}`).expect(404);
    await asAgent.post(`/tickets/${hidden.id}/messages`, { kind: 'note', content: 'E2E sneaky' }).expect(404);
    // The customer's page lists only the tickets the agent may see (subjects of the others never leak)
    const shared = (await boss.post('/contacts', { name: 'E2E Shared customer' }).expect(201)).body;
    await boss.post('/tickets', { inbox_id: other.id, subject: 'E2E shared, hidden', contact_id: shared.id }).expect(201);
    await boss.post('/tickets', { inbox_id: own.id, subject: 'E2E shared, visible', contact_id: shared.id }).expect(201);
    expect((await asAgent.get(`/contacts/${shared.id}`).expect(200)).body.tickets.map((t: any) => t.subject)).toEqual(['E2E shared, visible']);
    expect((await boss.get(`/contacts/${shared.id}`).expect(200)).body.tickets).toHaveLength(2);

    // 2. Custom roles: picked when inviting and when editing; "order_manage" can be given
    const role = (await boss.post('/custom-roles', { name: 'E2E Orders', permissions: ['conversation_manage', 'order_manage'] }).expect(201)).body;
    const invited = (await boss.post('/agents', { name: 'E2E Invited', email: 'e2e-invited@example.com', role: 'agent', custom_role_id: role.id }).expect(201)).body;
    expect(invited.custom_role_id).toBe(role.id);
    await boss.post('/agents', { name: 'E2E Bad role', email: 'e2e-badrole@example.com', custom_role_id: '00000000-0000-4000-8000-000000000000' }).expect(400);
    const admin = (await boss.patch(`/agents/${invited.id}`, { role: 'administrator' }).expect(200)).body;
    expect(admin).toMatchObject({ role: 'administrator', custom_role_id: null }); // an administrator has no custom role
    const back = (await boss.patch(`/agents/${invited.id}`, { custom_role_id: role.id }).expect(200)).body;
    expect(back).toMatchObject({ role: 'agent', custom_role_id: role.id });
    const plain = (await boss.patch(`/agents/${invited.id}`, { role: 'agent', custom_role_id: null }).expect(200)).body;
    expect(plain).toMatchObject({ role: 'agent', custom_role_id: null });

    // 3. Teams: a ticket given to a team with auto assignment goes to its online agent; with it off, to nobody
    await asAgent.patch('/agents/me', { availability: 'online' }).expect(200);
    const auto = (await boss.post('/teams', { name: 'E2E Auto team', allow_auto_assign: true }).expect(201)).body;
    const manual = (await boss.post('/teams', { name: 'E2E Manual team', allow_auto_assign: false }).expect(201)).body;
    for (const team of [auto, manual]) await boss.put(`/teams/${team.id}/members`, { member_ids: [agent.memberId] }).expect(200);

    const moved = await ticket(own.id, 'E2E to the team');
    const assigned = (await boss.patch(`/tickets/${moved.id}`, { team_id: auto.id }).expect(200)).body;
    expect(assigned.assignee_member_id).toBe(agent.memberId);
    const created = (await boss.post('/tickets', { inbox_id: own.id, subject: 'E2E new for the team', team_id: auto.id }).expect(201)).body;
    expect(created.assignee_member_id).toBe(agent.memberId);
    const notAuto = await ticket(own.id, 'E2E manual team');
    expect((await boss.patch(`/tickets/${notAuto.id}`, { team_id: manual.id }).expect(200)).body.assignee_member_id).toBeNull();
  }, 180_000);

  it('the demo ids (not "version 4" uuids) work as inbox agents and policy inboxes', async () => {
    // Seed ids like b1000000-0000-0000-0000-000000000001 are valid Postgres ids; @IsUUID() would refuse them
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Demo ids', channel_type: 'web' }).expect(201)).body;
    const saved = (await api(app, alex).patch(`/inboxes/${inbox.id}`, { member_ids: [ALEX_MEMBER] }).expect(200)).body;
    expect(saved.inbox_members).toEqual([{ member_id: ALEX_MEMBER }]);
    const policy = (await api(app, alex).post('/assignment-policies', { name: 'E2E Demo inbox policy', method: 'balanced', enabled: false, inbox_ids: [ABC_INBOX] }).expect(201)).body;
    expect(policy.assignment_policy_inboxes).toEqual([{ inbox_id: ABC_INBOX }]);
    await api(app, alex).delete(`/assignment-policies/${policy.id}`).expect(200);
  });

  it('audit logs: administrators\' settings changes, not agents\' own status or running a macro', async () => {
    const label = (await api(app, alex).post('/labels', { title: 'e2e-audited' }).expect(201)).body;
    await api(app, alex).patch(`/labels/${label.id}`, { color: '#2a78d6' }).expect(200);
    await api(app, ali).patch('/agents/me', { availability: 'busy' }).expect(200);
    await api(app, ali).patch('/agents/me', { availability: 'online' }).expect(200);

    await api(app, ali).get('/audit-logs').expect(403);
    const logs = (await api(app, alex).get('/audit-logs?per_page=50').expect(200)).body.data;
    const aboutLabel = logs.filter((l: any) => l.entity_id === label.id).map((l: any) => [l.action, l.changes?.fields, l.changes?.name, l.actor_name]);
    expect(aboutLabel).toEqual([
      ['label.updated', ['color'], 'e2e-audited', 'Alex Mercer'],
      ['label.created', ['title'], 'e2e-audited', 'Alex Mercer'],
    ]);
    expect(logs.some((l: any) => l.action.startsWith('agent.') && l.actor_name === 'Ali Hassan')).toBe(false);
  });

  it('SSO settings: saved; turning on needs the URL and the certificate', async () => {
    await api(app, ali).get('/account/sso').expect(403);
    const before = (await api(app, alex).get('/account/sso').expect(200)).body;
    await api(app, alex).put('/account/sso', { enabled: true, idp_sso_url: 'https://idp.example.com/sso' }).expect(400);
    await api(app, alex).put('/account/sso', { enabled: true, idp_sso_url: 'http://not-safe.example.com', idp_certificate: 'x' }).expect(400);
    const cert = '-----BEGIN CERTIFICATE-----\nMIIBE2E\n-----END CERTIFICATE-----';
    const saved = (await api(app, alex).put('/account/sso', { enabled: true, idp_sso_url: 'https://idp.example.com/sso', idp_certificate: cert }).expect(200)).body;
    expect(saved).toMatchObject({ enabled: true, idp_sso_url: 'https://idp.example.com/sso' });
    // Put it back the way it was
    await api(app, alex).put('/account/sso', { enabled: before.enabled, idp_sso_url: before.idp_sso_url, idp_certificate: before.idp_certificate }).expect(200);
  });
});
