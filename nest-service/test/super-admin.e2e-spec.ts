import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { api, cleanUp, login, startApp } from './helpers';

// Super Admin (like Chatwoot's /super_admin). Alex is a super admin in the demo data, Ali is not.
describe('Super Admin', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await startApp();
    [alex, ali] = await Promise.all([login(app, 'alex@abcfashion.pk'), login(app, 'ali@abcfashion.pk')]);
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('only super admins get in', async () => {
    await http().get('/super-admin/dashboard').expect(401);
    await api(app, ali).get('/super-admin/dashboard').expect(403);
    const dashboard = (await api(app, alex).get('/super-admin/dashboard').expect(200)).body;
    expect(dashboard.accounts).toBeGreaterThanOrEqual(2);
    expect(dashboard.users).toBeGreaterThanOrEqual(6);
    expect(dashboard.tickets_per_day).toHaveLength(30);
  });

  it('accounts: list, create, suspend, features, add a person, mark for deletion', async () => {
    const all = (await api(app, alex).get('/super-admin/accounts').expect(200)).body;
    expect(all.find((a: any) => a.name === 'ABC Fashion').members).toBeGreaterThan(0);

    const store = (await api(app, alex).post('/super-admin/accounts', { name: 'E2E Store', plan: 'shopify_plus' }).expect(201)).body;
    expect(store.slug).toMatch(/^e2e-store-/);

    const changed = (await api(app, alex).patch(`/super-admin/accounts/${store.id}`, { status: 'suspended', features: ['captain', 'calls'] }).expect(200)).body;
    expect(changed).toMatchObject({ status: 'suspended', features: ['captain', 'calls'] });
    await api(app, alex).patch(`/super-admin/accounts/${store.id}`, { features: ['teleport'] }).expect(400);

    await api(app, alex).post(`/super-admin/accounts/${store.id}/users`, { email: 'e2e-sa-new@example.com' }).expect(400); // new person needs a name
    await api(app, alex).post(`/super-admin/accounts/${store.id}/users`, { email: 'e2e-sa-owner@example.com', name: 'E2E Owner', role: 'administrator' }).expect(201);
    const details = (await api(app, alex).get(`/super-admin/accounts/${store.id}`).expect(200)).body;
    expect(details.members.map((m: any) => m.users.email)).toEqual(['e2e-sa-owner@example.com']);
    expect(details.counts).toEqual({ inboxes: 0, tickets: 0, contacts: 0 });

    const deleted = (await api(app, alex).delete(`/super-admin/accounts/${store.id}`).expect(200)).body;
    expect(deleted.status).toBe('deletion_requested');
  });

  it('users: create, search, protect yourself, "log in as", log out everywhere', async () => {
    const person = (await api(app, alex).post('/super-admin/users', { name: 'E2E Person', email: 'e2e-sa-person@example.com', password: 'password123' }).expect(201)).body;
    expect(person).toMatchObject({ has_password: true, is_super_admin: false });
    expect(person).not.toHaveProperty('password_hash');

    const found = (await api(app, alex).get('/super-admin/users?search=e2e-sa-person').expect(200)).body;
    expect(found.meta.total).toBe(1);
    await api(app, alex).patch(`/super-admin/users/${person.id}`, { display_name: 'E2E P.' }).expect(200);

    const me = (await api(app, alex).get('/auth/me').expect(200)).body.user;
    await api(app, alex).patch(`/super-admin/users/${me.id}`, { is_super_admin: false }).expect(400);
    await api(app, alex).delete(`/super-admin/users/${me.id}`).expect(400);

    // "Log in as": a working session for that person
    const session = (await api(app, alex).post(`/super-admin/users/${person.id}/impersonate`).expect(200)).body;
    const asPerson = await http().get('/auth/me').set('authorization', `Bearer ${session.access_token}`).expect(200);
    expect(asPerson.body.user.email).toBe('e2e-sa-person@example.com');

    // Log out everywhere → that session stops working
    const revoked = (await api(app, alex).post(`/super-admin/users/${person.id}/revoke-sessions`).expect(200)).body;
    expect(revoked.revoked).toBeGreaterThanOrEqual(1);
    await http().get('/auth/me').set('authorization', `Bearer ${session.access_token}`).expect(401);
  });

  it('agent bots and platform apps: the token is shown once, then only its first characters', async () => {
    await api(app, alex).post('/super-admin/agent-bots', { name: 'E2E Bot', outgoing_url: 'http://not-https.example' }).expect(400);
    const bot = (await api(app, alex).post('/super-admin/agent-bots', { name: 'E2E Bot', outgoing_url: 'https://bot.example/hook' }).expect(201)).body;
    expect(bot.token).toMatch(/^omd_bot_/);
    const listed = (await api(app, alex).get('/super-admin/agent-bots').expect(200)).body.find((b: any) => b.id === bot.id);
    expect(listed).not.toHaveProperty('token');
    expect(listed.token_prefix).toBe(bot.token.slice(0, 12));
    const renewed = (await api(app, alex).post(`/super-admin/agent-bots/${bot.id}/token`).expect(200)).body;
    expect(renewed.token).not.toBe(bot.token);
    await api(app, alex).delete(`/super-admin/agent-bots/${bot.id}`).expect(200);

    const platformApp = (await api(app, alex).post('/super-admin/platform-apps', { name: 'E2E App', webhook_url: 'https://app.example/hook' }).expect(201)).body;
    expect(platformApp.token).toMatch(/^omd_app_/);
    await api(app, alex).post(`/super-admin/platform-apps/${platformApp.id}/token`).expect(200);
    const apps = (await api(app, alex).get('/super-admin/platform-apps').expect(200)).body;
    expect(apps.find((a: any) => a.id === platformApp.id).access_tokens).toHaveLength(1); // the old token was revoked
    await api(app, alex).delete(`/super-admin/platform-apps/${platformApp.id}`).expect(200);
  });

  it('settings: values are saved; secrets are never sent back', async () => {
    const pages = (await api(app, alex).get('/super-admin/settings').expect(200)).body;
    expect(pages.map((p: any) => p.id)).toEqual(expect.arrayContaining(['general', 'custom_branding', 'captain', 'facebook', 'google', 'shopify']));
    const previousName = pages.find((p: any) => p.id === 'custom_branding').fields.find((f: any) => f.key === 'INSTALLATION_NAME').value;

    try {
      let saved = (await api(app, alex).put('/super-admin/settings/custom_branding', { values: { INSTALLATION_NAME: 'E2E Installation' } }).expect(200)).body;
      expect(saved.find((p: any) => p.id === 'custom_branding').fields.find((f: any) => f.key === 'INSTALLATION_NAME').value).toBe('E2E Installation');

      saved = (await api(app, alex).put('/super-admin/settings/linear', { values: { LINEAR_CLIENT_SECRET: 'e2e-very-secret' } }).expect(200)).body;
      expect(saved.find((p: any) => p.id === 'linear').fields.find((f: any) => f.key === 'LINEAR_CLIENT_SECRET')).toMatchObject({ value: null, has_value: true });
      const again = await api(app, alex).get('/super-admin/settings').expect(200);
      expect(JSON.stringify(again.body)).not.toContain('e2e-very-secret');

      await api(app, alex).put('/super-admin/settings/linear', { values: { FB_APP_SECRET: 'x' } }).expect(400); // not a key of this page
      await api(app, alex).put('/super-admin/settings/nope', { values: {} }).expect(404);
    } finally {
      await api(app, alex).put('/super-admin/settings/linear', { values: { LINEAR_CLIENT_SECRET: null } });
      await api(app, alex).put('/super-admin/settings/custom_branding', { values: { INSTALLATION_NAME: previousName } });
    }
  });

  it('monitor: instance health and user diagnostics', async () => {
    const health = (await api(app, alex).get('/super-admin/monitor/health').expect(200)).body;
    expect(health.database.ok).toBe(true);
    expect(health.migrations.map((m: any) => m.name)).toContain('migrations/005_super_admin.sql');
    expect(health.realtime).toHaveProperty('agents');

    const diagnostics = (await api(app, alex).get('/super-admin/monitor/diagnostics?email=alex@abcfashion.pk').expect(200)).body;
    expect(diagnostics.user.is_super_admin).toBe(true);
    expect(diagnostics.stores.length).toBe(2);
    await api(app, alex).get('/super-admin/monitor/diagnostics?email=nobody@example.com').expect(404);
  });
});
