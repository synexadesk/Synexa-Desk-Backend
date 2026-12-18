import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { totpCode } from '../src/common/totp';
import { InboundService } from '../src/modules/channels/inbound.service';
import { MailService } from '../src/modules/mail/mail.service';
import { ABC, ABC_INBOX, adminDb, agentSocket, api, cleanUp, login, startApp, TEST_AGENT, waitFor } from './helpers';

// My Inbox (notifications) and Profile settings.
// A fresh test agent "E2E Profile" is used, so the demo agents' settings never change.
describe('My Inbox and Profile settings', () => {
  let app: INestApplication;
  let alex: string;
  let me: string; // E2E Profile's token
  let memberId: string;
  const EMAIL = 'e2e-profile@example.com';
  let password = 'first-password-1';
  const http = () => request(app.getHttpServer());
  const emailsTo = (to: string) => app.get(MailService).recent.filter((e) => e.to === to);
  const logIn = (body: object = {}) =>
    http().post('/auth/login').set('user-agent', TEST_AGENT).send({ email: EMAIL, password, ...body });

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    // Alex invites the test agent; they accept and are logged in
    const agent = (await api(app, alex).post('/agents', { name: 'E2E Profile', email: EMAIL }).expect(201)).body;
    memberId = agent.id;
    const token = emailsTo(EMAIL).at(-1)!.text.match(/token=([\w-]+)/)![1];
    me = (await http().post('/auth/accept-invite').set('user-agent', TEST_AGENT).send({ token, password }).expect(200)).body.access_token;
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('assigned to you → My Inbox (live) + an email; read, snooze and delete', async () => {
    const socket = await agentSocket(app, me);
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Notify me' }).expect(201)).body;
    const live = waitFor(socket, 'notification.created', (n: any) => n.ticket_id === ticket.id);
    await api(app, alex).patch(`/tickets/${ticket.id}`, { assignee_member_id: memberId }).expect(200);
    expect((await live).type).toBe('assigned');
    socket.disconnect();

    const list = (await api(app, me).get('/notifications').expect(200)).body;
    expect(list.unread).toBe(1);
    expect(list.data[0]).toMatchObject({ type: 'assigned', actor_name: 'Alex Mercer', tickets: { number: ticket.number } });
    expect(emailsTo(EMAIL).at(-1)!.subject).toContain(`#${ticket.number}`); // "assigned" emails are on by default

    // Others can't see or touch it
    const id = list.data[0].id;
    await api(app, alex).patch(`/notifications/${id}`, { read: true }).expect(404);

    await api(app, me).patch(`/notifications/${id}`, { read: true }).expect(200);
    expect((await api(app, me).get('/notifications?status=unread').expect(200)).body.data).toHaveLength(0);

    await api(app, me).patch(`/notifications/${id}`, { read: false }).expect(200);
    await api(app, me).post('/notifications/read-all').expect(200);
    expect((await api(app, me).get('/notifications').expect(200)).body.unread).toBe(0);

    // Snoozed → hidden until then
    await api(app, me).post(`/notifications/${id}/snooze`, { until: new Date(Date.now() + 3_600_000).toISOString() }).expect(200);
    expect((await api(app, me).get('/notifications').expect(200)).body.meta.total).toBe(0);
    await api(app, me).post(`/notifications/${id}/snooze`, { until: new Date(Date.now() - 1000).toISOString() }).expect(200);

    // "Delete read" removes it
    expect((await api(app, me).post('/notifications/delete-read').expect(200)).body.deleted).toBe(1);
  });

  it('@mention in a note → a notification; turning it off in settings stops it', async () => {
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Mention me' }).expect(201)).body;
    await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'note', content: 'Can you check this @E2E Profile?' }).expect(201);
    const first = (await api(app, me).get('/notifications').expect(200)).body.data;
    expect(first.filter((n: any) => n.ticket_id === ticket.id).map((n: any) => n.type)).toEqual(['mention']);

    // Off in the app, on by email
    const settings = (await api(app, me).put('/profile/notification-settings', { settings: { mentioned: { email: true, push: false } } }).expect(200)).body;
    expect(settings.mentioned).toEqual({ email: true, push: false });
    expect(settings.ticket_assigned).toEqual({ email: true, push: true }); // the rest keep their defaults
    const emailsBefore = emailsTo(EMAIL).length;
    await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'note', content: '@e2e again please' }).expect(201);
    const after = (await api(app, me).get('/notifications').expect(200)).body.data;
    expect(after.filter((n: any) => n.ticket_id === ticket.id)).toHaveLength(1);
    expect(emailsTo(EMAIL).length).toBe(emailsBefore + 1);

    // Unknown setting names are refused
    await api(app, me).put('/profile/notification-settings', { settings: { nonsense: { email: true, push: true } } }).expect(400);
  });

  it('a new ticket → "new ticket" for the inbox\'s agents; the customer writes again → "new message"', async () => {
    const inbound = app.get(InboundService);
    const ref = { inboxId: ABC_INBOX, tenantId: ABC };
    const customer = { sourceId: `e2e-customer-${Date.now()}`, name: 'E2E Customer' };
    const { ticket } = (await inbound.receive(ref, { ...customer, text: 'E2E Hello' })) as any;

    // The inbox's agents: "assigned" for the one auto-assignment picked, "new ticket" for the others
    const db = await adminDb();
    const first = (await db.query('SELECT type, recipient_member_id FROM notifications WHERE ticket_id = $1', [ticket.id])).rows;
    await db.end();
    expect(first.some((n) => n.type === 'ticket_created')).toBe(true);
    for (const n of first) expect(n.type).toBe(n.recipient_member_id === ticket.assignee_member_id ? 'assigned' : 'ticket_created');
    expect(first.some((n) => n.recipient_member_id === memberId)).toBe(false); // E2E Profile is not on this inbox

    await api(app, alex).patch(`/tickets/${ticket.id}`, { assignee_member_id: memberId }).expect(200);
    await inbound.receive(ref, { ...customer, text: 'Any news?' });
    const list = (await api(app, me).get('/notifications').expect(200)).body.data.filter((n: any) => n.ticket_id === ticket.id);
    expect(list.map((n: any) => n.type)).toEqual(['new_message', 'assigned']);
    expect(list[0].body).toContain('Any news?');
  });

  it('profile and preferences; the email needs the password', async () => {
    const saved = (await api(app, me).patch('/profile', { display_name: 'E2E P.', font_size: 'large', send_hotkey: 'enter', signature: 'Thanks!', signature_enabled: true }).expect(200)).body;
    expect(saved).toMatchObject({ display_name: 'E2E P.', font_size: 'large', send_hotkey: 'enter', signature_enabled: true });
    expect(saved.password_hash).toBeUndefined();
    await api(app, me).patch('/profile', { font_size: 'huge' }).expect(400);
    await api(app, me).patch('/profile', { email: 'e2e-profile-2@example.com' }).expect(400);
    await api(app, me).patch('/profile', { email: 'e2e-profile@example.com' }).expect(200); // same email: no password needed
  });

  it('sessions: list, end one; a new password logs out the other sessions', async () => {
    const other = (await logIn().expect(200)).body.access_token;
    const sessions = (await api(app, me).get('/profile/sessions').expect(200)).body;
    expect(sessions.filter((s: any) => s.current)).toHaveLength(1);
    expect(sessions.length).toBeGreaterThanOrEqual(2);

    await api(app, me).post('/profile/password', { current_password: 'wrong-one', new_password: 'second-password-2' }).expect(400);
    await api(app, me).post('/profile/password', { current_password: password, new_password: 'second-password-2' }).expect(200);
    password = 'second-password-2';
    await api(app, other).get('/profile').expect(401); // logged out
    await api(app, me).get('/profile').expect(200); // this one stays

    const third = (await logIn().expect(200)).body.access_token;
    const thirdId = (await api(app, me).get('/profile/sessions')).body.find((s: any) => !s.current).id;
    await api(app, me).delete(`/profile/sessions/${thirdId}`).expect(200);
    await api(app, third).get('/profile').expect(401);
  });

  it('two-factor: set up with a code, then login asks for it', async () => {
    const { secret, otpauth_url } = (await api(app, me).post('/profile/mfa/setup').expect(200)).body;
    expect(otpauth_url).toContain(`secret=${secret}`);
    await api(app, me).post('/profile/mfa/enable', { code: '000000' === totpCode(secret) ? '111111' : '000000' }).expect(400);
    await api(app, me).post('/profile/mfa/enable', { code: totpCode(secret) }).expect(200);
    expect((await api(app, me).get('/profile')).body.mfa_enabled).toBe(true);

    expect((await logIn().expect(200)).body).toEqual({ mfa_required: true }); // no tokens yet
    await logIn({ code: totpCode(secret, Date.now(), 5) }).expect(401); // an old code
    expect((await logIn({ code: totpCode(secret) }).expect(200)).body.access_token).toBeDefined();

    await api(app, me).post('/profile/mfa/disable', { password: 'wrong-one' }).expect(400);
    await api(app, me).post('/profile/mfa/disable', { password }).expect(200);
    expect((await logIn().expect(200)).body.access_token).toBeDefined();
  });

  it('personal API token: works like a login; a new one replaces the old', async () => {
    const { token } = (await api(app, me).post('/profile/access-token').expect(200)).body;
    expect(token).toMatch(/^omd_usr_/);
    expect((await api(app, token).get('/profile').expect(200)).body.access_token.token_prefix).toBe(token.slice(0, 12));
    await api(app, token).get('/notifications').expect(200); // store pages too

    const { token: newer } = (await api(app, me).post('/profile/access-token').expect(200)).body;
    await api(app, token).get('/profile').expect(401);
    await api(app, newer).get('/profile').expect(200);
  });
});
