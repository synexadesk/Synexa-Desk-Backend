import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { InboundService } from '../src/modules/channels/inbound.service';
import { RetentionService } from '../src/modules/timers/retention.service';
import { adminDb, api, cleanUp, startApp, TEST_AGENT } from './helpers';

// Settings → Account → "Delete finished chats after N days": once a day, old solved / closed chats go,
// with their messages, and so do their customers who have no chat left. Off by default.
describe('Chat retention (old finished chats are deleted)', () => {
  let app: INestApplication;
  let boss: ReturnType<typeof api>;
  let storeId: string;
  let inboxId: string;
  let offChatId: string; // the old chat of the first test (solved 400 days ago)
  const http = () => request(app.getHttpServer());

  // A customer writes → a new chat
  const chat = async (customer: string, text: string) =>
    ((await app.get(InboundService).receive({ inboxId, tenantId: storeId }, { sourceId: `e2e-retention-${customer}`, name: `E2E ${customer}`, text })) as any).ticket as { id: string; contact_id: string };
  // Give a chat a status and an age (its last activity so many days ago)
  const age = async (ticketId: string, status: string, days: number) => {
    const db = await adminDb();
    try {
      await db.query(`UPDATE tickets SET status = $2, last_activity_at = now() - make_interval(days => $3) WHERE id = $1`, [ticketId, status, days]);
    } finally {
      await db.end();
    }
  };
  const count = async (sql: string, params: unknown[]) => {
    const db = await adminDb();
    try {
      return Number((await db.query(sql, params)).rows[0].count);
    } finally {
      await db.end();
    }
  };
  const ticketExists = async (id: string) => (await count(`SELECT count(*) FROM tickets WHERE id = $1`, [id])) === 1;
  const contactExists = async (id: string) => (await count(`SELECT count(*) FROM contacts WHERE id = $1`, [id])) === 1;

  beforeAll(async () => {
    app = await startApp();
    const session = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
      .send({ name: 'E2E Retention Boss', email: 'e2e-retention-boss@example.com', password: 'password123', store_name: 'E2E Retention Store' }).expect(201)).body;
    storeId = session.stores[0].tenant_id;
    boss = api(app, session.access_token, storeId);
    inboxId = (await boss.post('/inboxes', { name: 'E2E Retention Web', channel_type: 'web', auto_assign: false }).expect(201)).body.id;
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('is off by default: nothing is deleted', async () => {
    expect((await boss.get('/account').expect(200)).body.chat_retention_days).toBe(0);
    offChatId = (await chat('off', 'An old question')).id;
    await age(offChatId, 'solved', 400);
    await app.get(RetentionService).run();
    expect(await ticketExists(offChatId)).toBe(true);
  });

  it('only the offered choices can be saved', async () => {
    await boss.patch('/account', { chat_retention_days: 10 }).expect(400);
    await boss.patch('/account', { chat_retention_days: 'soon' }).expect(400);
    expect((await boss.patch('/account', { chat_retention_days: 90 }).expect(200)).body.chat_retention_days).toBe(90);
  });

  it('deletes finished chats past the setting (and customers with no chat left); keeps open and recent chats, and customers with another chat', async () => {
    await boss.patch('/account', { chat_retention_days: 90 }).expect(200);
    const solvedLongAgo = await chat('gone', 'Where is my order?'); // solved 100 days ago → deleted, and its customer too
    const closedLongAgo = await chat('closed', 'Thanks'); // closed 200 days ago → deleted
    const solvedRecently = await chat('recent', 'Recent question'); // solved 10 days ago → stays
    const stillOpen = await chat('open', 'Still waiting'); // open, quiet for 300 days → stays (not finished)
    const firstOfTwo = await chat('both', 'First question'); // solved 120 days ago → deleted, but this customer has another chat
    const second = (await boss.post('/tickets', { inbox_id: inboxId, subject: 'E2E second chat', contact_id: firstOfTwo.contact_id }).expect(201)).body;
    await age(solvedLongAgo.id, 'solved', 100);
    await age(closedLongAgo.id, 'closed', 200);
    await age(solvedRecently.id, 'solved', 10);
    await age(stillOpen.id, 'open', 300);
    await age(firstOfTwo.id, 'solved', 120);

    const result = await app.get(RetentionService).run();
    expect(result.deleted).toBe(4); // solvedLongAgo, closedLongAgo, firstOfTwo, and the first test's chat (now past the setting too)
    expect(await ticketExists(offChatId)).toBe(false);

    expect(await ticketExists(solvedLongAgo.id)).toBe(false);
    expect(await ticketExists(closedLongAgo.id)).toBe(false);
    expect(await ticketExists(firstOfTwo.id)).toBe(false);
    expect(await count(`SELECT count(*) FROM messages WHERE ticket_id = $1`, [solvedLongAgo.id])).toBe(0); // the messages went with it
    expect(await ticketExists(solvedRecently.id)).toBe(true);
    expect(await ticketExists(stillOpen.id)).toBe(true);
    expect(await ticketExists(second.id)).toBe(true);

    expect(await contactExists(solvedLongAgo.contact_id)).toBe(false); // no chat left
    expect(await contactExists(closedLongAgo.contact_id)).toBe(false);
    expect(await contactExists(firstOfTwo.contact_id)).toBe(true); // still has the second chat
    expect(await contactExists(solvedRecently.contact_id)).toBe(true);

    // The store can see that it happened (no customer data in the line)
    const logs = (await boss.get('/audit-logs').expect(200)).body.data.filter((l: any) => l.action === 'chats.retention_deleted');
    expect(logs[0]).toMatchObject({ actor_name: 'Synexa Desk (automatic)', changes: { chats: 4, older_than_days: 90 } });

    // Nothing left to do: a second run deletes nothing
    expect((await app.get(RetentionService).run()).deleted).toBe(0);
  });
});
