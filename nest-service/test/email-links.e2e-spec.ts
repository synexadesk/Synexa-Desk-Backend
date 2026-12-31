import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MailService } from '../src/modules/mail/mail.service';
import { api, cleanUp, login, PASSWORD, startApp, TEST_AGENT } from './helpers';

// Emails with a one-time link (invite, password reset) and sign-up.
// There is no SMTP in the tests: the emails are read from MailService.recent.
describe('Invites, password reset and sign-up', () => {
  let app: INestApplication;
  let alex: string;
  const http = () => request(app.getHttpServer());

  // The token from the newest email to this address
  const tokenFromEmail = (to: string) => {
    const email = [...app.get(MailService).recent].reverse().find((e) => e.to === to);
    return email?.text.match(/token=([\w-]+)/)?.[1];
  };

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('invite: an email with a link → set a password → logged in, and the link works only once', async () => {
    const agent = (await api(app, alex).post('/agents', { name: 'E2E Invitee', email: 'e2e-invitee@example.com' }).expect(201)).body;
    expect(agent.invite_email_sent).toBe(true);
    const token = tokenFromEmail('e2e-invitee@example.com')!;
    expect(token).toBeDefined();

    const info = (await http().get(`/auth/invite?token=${token}`).expect(200)).body;
    expect(info).toEqual({ email: 'e2e-invitee@example.com', name: 'E2E Invitee', store_name: 'ABC Fashion', has_password: false });

    await http().post('/auth/accept-invite').send({ token }).expect(400); // no password yet
    const session = (await http().post('/auth/accept-invite').set('user-agent', TEST_AGENT).send({ token, password: 'new-password-1' }).expect(200)).body;
    expect(session.stores.map((s: { tenant_name: string }) => s.tenant_name)).toEqual(['ABC Fashion']);
    await http().post('/auth/accept-invite').send({ token, password: 'new-password-1' }).expect(400); // used

    await http().post('/auth/login').send({ email: 'e2e-invitee@example.com', password: 'new-password-1' }).expect(200);
    const agents = (await api(app, alex).get('/agents').expect(200)).body;
    expect(agents.find((a: any) => a.id === agent.id).invitation_accepted_at).not.toBeNull();
    await api(app, alex).post(`/agents/${agent.id}/resend-invite`).expect(400); // already accepted
  });

  it('resend invite: a new link, and the old one stops working', async () => {
    const agent = (await api(app, alex).post('/agents', { name: 'E2E Later', email: 'e2e-later@example.com' }).expect(201)).body;
    const first = tokenFromEmail('e2e-later@example.com')!;
    await api(app, alex).post(`/agents/${agent.id}/resend-invite`).expect(200);
    const second = tokenFromEmail('e2e-later@example.com')!;
    expect(second).not.toBe(first);
    await http().get(`/auth/invite?token=${first}`).expect(400);
    await http().get(`/auth/invite?token=${second}`).expect(200);
  });

  it('forgot password: same answer for unknown emails; the reset link logs out old sessions', async () => {
    const before = app.get(MailService).recent.length;
    await http().post('/auth/forgot-password').send({ email: 'nobody-e2e@example.com' }).expect(200);
    expect(app.get(MailService).recent.length).toBe(before); // nothing sent, nothing told

    const oldSession = (await http().post('/auth/login').set('user-agent', TEST_AGENT).send({ email: 'e2e-invitee@example.com', password: 'new-password-1' }).expect(200)).body;
    await http().post('/auth/forgot-password').send({ email: 'e2e-invitee@example.com' }).expect(200);
    const token = tokenFromEmail('e2e-invitee@example.com')!;

    await http().post('/auth/reset-password').send({ token, password: 'short' }).expect(400);
    await http().post('/auth/reset-password').send({ token, password: 'onlylettersinhere' }).expect(400); // no number
    await http().post('/auth/reset-password').send({ token, password: '1234567890123' }).expect(400); // no letter
    await http().post('/auth/reset-password').send({ token, password: 'abc123456' }).expect(400); // 9 characters
    await http().post('/auth/reset-password').send({ token, password: 'brand-new-pass-7' }).expect(200);
    await http().post('/auth/reset-password').send({ token, password: 'brand-new-pass-7' }).expect(400); // used

    await http().get('/auth/me').set('authorization', `Bearer ${oldSession.access_token}`).expect(401);
    await http().post('/auth/login').send({ email: 'e2e-invitee@example.com', password: 'new-password-1' }).expect(401);
    await http().post('/auth/login').send({ email: 'e2e-invitee@example.com', password: 'brand-new-pass-7' }).expect(200);
  });

  it('sign-up: a new store with its administrator; Super Admin can turn sign-up off', async () => {
    const body = { name: 'E2E Founder', email: 'e2e-founder@example.com', password: PASSWORD, store_name: 'E2E Founder Store' };
    const session = (await http().post('/auth/signup').set('user-agent', TEST_AGENT).send(body).expect(201)).body;
    expect(session.stores).toEqual([expect.objectContaining({ tenant_name: 'E2E Founder Store', role: 'administrator' })]);
    expect(app.get(MailService).recent.at(-1)?.subject).toContain('Welcome');
    await http().post('/auth/signup').send(body).expect(409); // email already used

    await api(app, alex).put('/super-admin/settings/general', { values: { ENABLE_ACCOUNT_SIGNUP: false } }).expect(200);
    try {
      await http().post('/auth/signup').send({ ...body, email: 'e2e-founder2@example.com' }).expect(403);
    } finally {
      await api(app, alex).put('/super-admin/settings/general', { values: { ENABLE_ACCOUNT_SIGNUP: null } });
    }
  });
});
