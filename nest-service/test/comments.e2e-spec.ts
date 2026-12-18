import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { hmac } from '../src/common/security';
import { startFakeProvider } from './fake-provider';
import { ALI_MEMBER, api, cleanUp, login, startApp } from './helpers';

// Part G: comments under Instagram / Facebook posts — in through Meta's webhook, moderated by agents (no AI)
describe('Comment to review', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;
  let igInbox: string;
  let fbInbox: string;
  const http = () => request(app.getHttpServer());
  // Meta signs every webhook with the app secret
  const postMeta = (body: object) => {
    const raw = JSON.stringify(body);
    return http().post('/webhooks/meta').set('content-type', 'application/json').set('x-hub-signature-256', `sha256=${hmac('sha256', 'e2e-meta-secret', raw, 'hex')}`).send(raw).expect(200);
  };
  const igComment = (id: string, text: string, fromId = 'e2e-user-1', username = 'e2e_sara') => ({
    object: 'instagram',
    entry: [{ id: 'e2e-ig-account', changes: [{ field: 'comments', value: { id, text, from: { id: fromId, username }, media: { id: 'e2e-ig-post' } } }] }],
  });
  const list = async (query = '') => (await api(app, alex).get(`/comment-review/comments${query}`).expect(200)).body as any[];
  const find = async (externalBody: string) => (await list()).find((c) => c.body === externalBody);
  const act = (id: string, body: object) => api(app, alex).post(`/comment-review/comments/${id}/actions`, body);

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    igInbox = (await api(app, alex).post('/inboxes', { name: 'E2E IG Comments', channel_type: 'instagram' }).expect(201)).body.id;
    await api(app, alex).post(`/inboxes/${igInbox}/connect`, { credentials: { instagram_account_id: 'e2e-ig-account', page_access_token: 'good-token' } }).expect(200);
    fbInbox = (await api(app, alex).post('/inboxes', { name: 'E2E FB Page', channel_type: 'messenger' }).expect(201)).body.id;
    await api(app, alex).post(`/inboxes/${fbInbox}/connect`, { credentials: { page_id: 'e2e-fb-page', page_access_token: 'good-token' } }).expect(200);
  });
  afterAll(async () => {
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('comments come in through the webhook (once; our own replies are skipped); Facebook pages subscribe to "feed"', async () => {
    const subscribed = fake.calls.find((c) => c.path === '/graph/e2e-fb-page/subscribed_apps')!;
    expect(subscribed.body.subscribed_fields).toContain('feed');

    await postMeta(igComment('e2e-c1', 'E2E is this dress in stock?'));
    await postMeta(igComment('e2e-c1', 'E2E is this dress in stock?')); // Meta sends again
    await postMeta(igComment('e2e-c-ours', 'E2E our own reply', 'e2e-ig-account', 'abcfashion.pk')); // our account
    await postMeta({
      object: 'page',
      entry: [{ id: 'e2e-fb-page', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'e2e-fb-c1', post_id: 'e2e-fb-post', message: 'E2E what is the price?', from: { id: 'e2e-user-2', name: 'E2E Ali Raza' } } }] }],
    });

    const all = (await list()).filter((c) => c.body.startsWith('E2E'));
    expect(all.map((c) => [c.platform, c.body, c.status]).sort()).toEqual([
      ['facebook', 'E2E what is the price?', 'new'],
      ['instagram', 'E2E is this dress in stock?', 'new'],
    ]);
    expect(all.find((c) => c.platform === 'instagram').author).toEqual({ handle: 'e2e_sara', name: 'e2e_sara' });
    expect(all[0].ai.reason).toContain('Not checked by AI');

    // The page's filters
    expect((await list('?platforms=facebook')).filter((c) => c.body.startsWith('E2E'))).toHaveLength(1);
    expect((await list('?search=dress')).map((c) => c.body)).toEqual(['E2E is this dress in stock?']);
    const meta = (await api(app, alex).get('/comment-review/meta').expect(200)).body;
    expect(meta.posts.filter((p: any) => p.platform !== 'tiktok').length).toBeGreaterThanOrEqual(2);
    expect(meta.agents.some((a: any) => a.name === 'Alex Mercer' && a.role === 'admin')).toBe(true);
  });

  it('reply in public (Instagram) → posted on Instagram, comment resolved', async () => {
    const comment = await find('E2E is this dress in stock?');
    await act(comment.id, { type: 'reply', text: ' ' }).expect(400);
    const detail = (await act(comment.id, { type: 'reply', text: 'Yes! Sizes S–L are in stock.' }).expect(200)).body;
    expect(detail).toMatchObject({ status: 'resolved', post: { platform: 'instagram' } });
    expect(detail.thread).toEqual([expect.objectContaining({ kind: 'agent', author: 'Alex Mercer', body: 'Yes! Sizes S–L are in stock.' })]);
    const sent = fake.calls.find((c) => c.path === '/graph/e2e-c1/replies')!;
    expect(sent.body).toEqual({ message: 'Yes! Sizes S–L are in stock.' });
    expect(sent.headers.authorization).toBe('Bearer good-token');
    await act(comment.id, { type: 'resolve' }).expect(409); // already resolved
  });

  it('assign, hide / show again, notes, delete (Facebook) — and deleted is final', async () => {
    const comment = await find('E2E what is the price?');
    expect((await act(comment.id, { type: 'assign', assigneeId: ALI_MEMBER }).expect(200)).body).toMatchObject({ status: 'assigned', assigneeId: ALI_MEMBER });
    expect((await act(comment.id, { type: 'assign', assigneeId: null }).expect(200)).body.status).toBe('new');

    expect((await act(comment.id, { type: 'hide' }).expect(200)).body.status).toBe('hidden');
    expect(fake.calls.filter((c) => c.path === '/graph/e2e-fb-c1').map((c) => c.body)).toEqual([{ is_hidden: true }]);
    expect((await act(comment.id, { type: 'restore' }).expect(200)).body.status).toBe('new');
    expect(fake.calls.filter((c) => c.path === '/graph/e2e-fb-c1').at(-1)!.body).toEqual({ is_hidden: false });

    const noted = (await api(app, alex).post(`/comment-review/comments/${comment.id}/notes`, { body: 'Price list sent by DM' }).expect(200)).body;
    expect(noted.notes).toEqual([expect.objectContaining({ authorName: 'Alex Mercer', body: 'Price list sent by DM' })]);

    expect((await act(comment.id, { type: 'delete' }).expect(200)).body.status).toBe('deleted');
    expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === '/graph/e2e-fb-c1')).toBe(true);
    await act(comment.id, { type: 'restore' }).expect(409);
    await act(comment.id, { type: 'assign', assigneeId: ALI_MEMBER }).expect(409);

    // What happened, newest first
    const audit = (await api(app, alex).get('/comment-review/audit').expect(200)).body.filter((a: any) => a.entityId === comment.id);
    expect(audit.map((a: any) => a.action)).toEqual(['comment.delete', 'note.added', 'comment.restore', 'comment.hide', 'comment.assign', 'comment.assign']);
    expect(audit[0]).toMatchObject({ actor: { name: 'Alex Mercer', role: 'admin' }, summary: "Deleted @E2E Ali Raza's comment (status: New → Deleted)" });
  });

  it('bulk: assign several at once; a disconnected account can\'t be changed on the platform', async () => {
    await postMeta(igComment('e2e-c2', 'E2E bulk one'));
    await postMeta(igComment('e2e-c3', 'E2E bulk two'));
    const ids = [(await find('E2E bulk one')).id, (await find('E2E bulk two')).id];
    expect((await api(app, alex).post('/comment-review/comments/bulk', { ids, type: 'assign', assigneeId: ALI_MEMBER }).expect(200)).body).toEqual({ updated: 2 });
    expect((await list('?assignee=' + ALI_MEMBER)).filter((c) => ids.includes(c.id))).toHaveLength(2);

    await api(app, alex).post(`/inboxes/${igInbox}/disconnect`).expect(200);
    const refused = await act(ids[0], { type: 'hide' }).expect(400);
    expect(refused.body.message).toContain('Connect this Instagram / Facebook account again');
    expect((await act(ids[0], { type: 'resolve' }).expect(200)).body.status).toBe('resolved'); // OmniDesk-only actions still work
  });
});
