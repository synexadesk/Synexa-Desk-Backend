import { INestApplication } from '@nestjs/common';
import { ALEX_MEMBER, ALI_MEMBER, api, cleanUp, login, startApp } from './helpers';

// Settings pages: account, agents, teams, inboxes, labels, canned responses
describe('Settings', () => {
  let app: INestApplication;
  let alex: string;

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('account: reads and saves, and rejects bad values', async () => {
    const before = (await api(app, alex).get('/account').expect(200)).body;
    expect(before.name).toBe('ABC Fashion');

    await api(app, alex).patch('/account', { auto_resolve_days: 500 }).expect(400); // max 90
    await api(app, alex).patch('/account', { unknown_field: 1 }).expect(400); // unknown fields are refused
    const saved = await api(app, alex).patch('/account', { auto_resolve_days: before.auto_resolve_days }).expect(200);
    expect(saved.body.auto_resolve_days).toBe(before.auto_resolve_days);
  });

  it('labels: create, duplicate, update, delete', async () => {
    await api(app, alex).post('/labels', { title: 'Has Spaces' }).expect(400);
    const label = (await api(app, alex).post('/labels', { title: 'e2e-vip', color: '#ff0000' }).expect(201)).body;
    await api(app, alex).post('/labels', { title: 'e2e-vip' }).expect(409); // already exists
    const updated = await api(app, alex).patch(`/labels/${label.id}`, { color: '#00ff00' }).expect(200);
    expect(updated.body.color).toBe('#00ff00');
    await api(app, alex).patch(`/labels/${label.id}`, { title: null }).expect(400); // a required field can't be emptied
    await api(app, alex).delete(`/labels/${label.id}`).expect(200);
    await api(app, alex).delete(`/labels/${label.id}`).expect(404);
  });

  it('canned responses: create and search', async () => {
    await api(app, alex).post('/canned-responses', { short_code: 'e2e-hello', content: 'Hello from the E2E test' }).expect(201);
    const found = await api(app, alex).get('/canned-responses?search=E2E%20test').expect(200);
    expect(found.body.map((c: { short_code: string }) => c.short_code)).toContain('e2e-hello');
  });

  it('teams: create and set members', async () => {
    const team = (await api(app, alex).post('/teams', { name: 'E2E Night shift' }).expect(201)).body;
    const withMembers = await api(app, alex).put(`/teams/${team.id}/members`, { member_ids: [ALEX_MEMBER, ALI_MEMBER] }).expect(200);
    expect(withMembers.body.team_members).toHaveLength(2);
    // a member id that is not in this store
    await api(app, alex).put(`/teams/${team.id}/members`, { member_ids: ['b2000000-0000-0000-0000-000000000006'] }).expect(400);
  });

  it('inboxes: secrets are never returned, channel type is checked', async () => {
    await api(app, alex).post('/inboxes', { name: 'E2E Fax', channel_type: 'fax' }).expect(400);
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Website', channel_type: 'web' }).expect(201)).body;
    expect(inbox.secrets_encrypted).toBeUndefined();
    const list = (await api(app, alex).get('/inboxes').expect(200)).body;
    expect(list.every((i: object) => !('secrets_encrypted' in i))).toBe(true);
    await api(app, alex).delete(`/inboxes/${inbox.id}`).expect(200);
  });

  it('agents: invite someone new', async () => {
    const agent = (await api(app, alex).post('/agents', { name: 'E2E Person', email: 'e2e-person@example.com' }).expect(201)).body;
    expect(agent.role).toBe('agent');
    expect(agent.users.email).toBe('e2e-person@example.com');
    await api(app, alex).post('/agents', { name: 'E2E Person', email: 'e2e-person@example.com' }).expect(409); // already in this store
    await api(app, alex).delete(`/agents/${ALEX_MEMBER}`).expect(400); // can't remove yourself
  });
});
