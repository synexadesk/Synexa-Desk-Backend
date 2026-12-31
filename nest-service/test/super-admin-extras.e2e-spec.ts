import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MailService } from '../src/modules/mail/mail.service';
import { api, cleanUp, login, startApp } from './helpers';

// Super Admin extras: platform banners, account status history, avatar, test email, "log in as" link.
describe('Super Admin extras', () => {
  let app: INestApplication;
  let alex: string; // super admin in the demo data
  let ali: string; // not a super admin
  const http = () => request(app.getHttpServer());
  const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();

  beforeAll(async () => {
    app = await startApp();
    [alex, ali] = await Promise.all([login(app, 'alex@abcfashion.pk'), login(app, 'ali@abcfashion.pk')]);
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('platform banners: only a super admin manages them, everyone logged in sees the ones showing now', async () => {
    await api(app, ali).post('/super-admin/banners', { message: 'E2E nope' }).expect(403);
    await api(app, alex).post('/super-admin/banners', { message: 'E2E bad level', level: 'loud' }).expect(400);

    const now = (await api(app, alex).post('/super-admin/banners', { message: 'E2E showing now', level: 'warning' }).expect(201)).body;
    await api(app, alex).post('/super-admin/banners', { message: 'E2E not yet', starts_at: hours(5) }).expect(201);
    await api(app, alex).post('/super-admin/banners', { message: 'E2E ended', ends_at: hours(-5) }).expect(201);
    const off = (await api(app, alex).post('/super-admin/banners', { message: 'E2E switched off', active: false }).expect(201)).body;

    await http().get('/platform-banners').expect(401);
    const seen = (await api(app, ali).get('/platform-banners').expect(200)).body.filter((b: any) => b.message.startsWith('E2E'));
    expect(seen.map((b: any) => b.message)).toEqual(['E2E showing now']);
    expect(seen[0].level).toBe('warning');

    expect((await api(app, alex).get('/super-admin/banners').expect(200)).body.filter((b: any) => b.message.startsWith('E2E'))).toHaveLength(4);

    await api(app, alex).patch(`/super-admin/banners/${off.id}`, { active: true }).expect(200);
    const afterOn = (await api(app, ali).get('/platform-banners').expect(200)).body.filter((b: any) => b.message.startsWith('E2E'));
    expect(afterOn).toHaveLength(2);

    await api(app, alex).delete(`/super-admin/banners/${now.id}`).expect(200);
    const afterDelete = (await api(app, ali).get('/platform-banners').expect(200)).body.filter((b: any) => b.message.startsWith('E2E'));
    expect(afterDelete.map((b: any) => b.message)).toEqual(['E2E switched off']);
  });

  it('account status history: every real change is written down with who and why', async () => {
    const store = (await api(app, alex).post('/super-admin/accounts', { name: 'E2E History Store' }).expect(201)).body;

    await api(app, alex).patch(`/super-admin/accounts/${store.id}`, { status: 'suspended', reason: 'Payment overdue' }).expect(200);
    await api(app, alex).patch(`/super-admin/accounts/${store.id}`, { status: 'suspended' }).expect(200); // same status: nothing written
    await api(app, alex).patch(`/super-admin/accounts/${store.id}`, { name: 'E2E History Store 2' }).expect(200); // no status: nothing written
    await api(app, alex).patch(`/super-admin/accounts/${store.id}`, { status: 'active', reason: 'Paid' }).expect(200);

    const history = (await api(app, alex).get(`/super-admin/accounts/${store.id}`).expect(200)).body.status_history;
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ from_status: 'suspended', to_status: 'active', reason: 'Paid', by: 'Alex Mercer' });
    expect(history[1]).toMatchObject({ from_status: 'active', to_status: 'suspended', reason: 'Payment overdue' });
  });

  it('users: remove the picture, send a test email, open the app with a one-time link', async () => {
    const person = (await api(app, alex).post('/super-admin/users', { name: 'E2E Link Person', email: 'e2e-sa-link@example.com', password: 'password123' }).expect(201)).body;

    const noAvatar = (await api(app, alex).delete(`/super-admin/users/${person.id}/avatar`).expect(200)).body;
    expect(noAvatar.avatar_url).toBeNull();

    const mail = app.get(MailService);
    const sent = (await api(app, alex).post(`/super-admin/users/${person.id}/test-email`).expect(200)).body;
    expect(sent.sent_to).toBe('e2e-sa-link@example.com');
    expect(mail.recent[mail.recent.length - 1]).toMatchObject({ to: 'e2e-sa-link@example.com', subject: 'Synexa Desk test email' });

    await api(app, ali).post(`/super-admin/users/${person.id}/impersonation-link`).expect(403);
    const link = (await api(app, alex).post(`/super-admin/users/${person.id}/impersonation-link`).expect(200)).body;
    expect(link.url).toContain('/impersonate?token=');
    const token = link.url.split('token=')[1];

    const session = (await http().post('/super-admin/impersonation/redeem').send({ token }).expect(200)).body;
    const asPerson = await http().get('/auth/me').set('authorization', `Bearer ${session.access_token}`).expect(200);
    expect(asPerson.body.user.email).toBe('e2e-sa-link@example.com');

    await http().post('/super-admin/impersonation/redeem').send({ token }).expect(401); // a link works once
    await http().post('/super-admin/impersonation/redeem').send({ token: 'not-a-real-token-at-all' }).expect(401);
  });
});
