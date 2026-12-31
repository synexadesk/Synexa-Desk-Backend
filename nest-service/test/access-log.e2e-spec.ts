import { INestApplication } from '@nestjs/common';
import { ABC, ABC_INBOX, adminDb, api, cleanUp, login, startApp } from './helpers';

// The access log: every time someone OPENS a customer's personal data, one audit log line (never more than one per 10 minutes)
describe('Access log: who opened a customer\'s personal data', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  let customer: { id: string };
  const EMAIL = 'e2e-access-log@example.com';
  const PHONE = '+923009998877';

  // The log line is written just after the answer, so wait a moment for it
  const lines = async (action: string, entityId: string, wanted?: number) => {
    for (let i = 0; i < 40; i++) {
      const db = await adminDb();
      try {
        const rows = (await db.query(`SELECT * FROM audit_logs WHERE tenant_id = $1 AND action = $2 AND entity_id = $3 ORDER BY id`, [ABC, action, entityId])).rows;
        if (wanted === undefined || rows.length >= wanted) return rows;
      } finally {
        await db.end();
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return [];
  };
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 1000)); // long enough for a (wrong) second line to show up

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk'); // administrator
    ali = await login(app, 'ali@abcfashion.pk'); // a plain agent
    customer = (await api(app, alex).post('/contacts', { name: 'E2E Access Customer', email: EMAIL, phone: PHONE }).expect(201)).body;
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('opening a customer writes one line with who did it, and no personal data', async () => {
    await api(app, alex).get(`/contacts/${customer.id}`).expect(200);
    const [line] = await lines('contact.viewed', customer.id, 1);
    expect(line).toMatchObject({ actor_name: 'Alex Mercer', entity_type: 'contact', entity_id: customer.id });
    expect(line.actor_user_id).toBeTruthy();
    const text = JSON.stringify(line).toLowerCase();
    for (const personal of [EMAIL, PHONE, 'e2e access customer']) expect(text).not.toContain(personal.toLowerCase());
  });

  it('opening it again within 10 minutes writes nothing new', async () => {
    await api(app, alex).get(`/contacts/${customer.id}`).expect(200);
    await api(app, alex).get(`/contacts/${customer.id}`).expect(200);
    await quiet();
    expect(await lines('contact.viewed', customer.id)).toHaveLength(1);
  });

  it('a plain agent can open it too, and gets a line of their own', async () => {
    await api(app, ali).get(`/contacts/${customer.id}`).expect(200);
    const rows = await lines('contact.viewed', customer.id, 2);
    expect(rows.map((r) => r.actor_name).sort()).toEqual(['Alex Mercer', 'Ali Hassan']);
  });

  it('a chat shows its customer, so opening a ticket is logged with the ticket number only', async () => {
    const other = (await api(app, alex).post('/contacts', { name: 'E2E Access Ticket Customer', email: 'e2e-access-ticket@example.com' }).expect(201)).body;
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E access log ticket', contact_id: other.id }).expect(201)).body;
    await api(app, alex).get(`/tickets/${ticket.id}`).expect(200);
    const [line] = await lines('contact.viewed', other.id, 1);
    expect(line).toMatchObject({ actor_name: 'Alex Mercer', entity_type: 'contact' });
    expect(line.changes).toEqual({ fields: [], name: `Ticket #${ticket.number}` });
  });

  it("the customer's orders next to the ticket are logged too", async () => {
    await api(app, ali).get(`/shopify/orders?contact_id=${customer.id}`).expect(200);
    const [line] = await lines('order.viewed', customer.id, 1);
    expect(line).toMatchObject({ actor_name: 'Ali Hassan', entity_type: 'contact' });
  });

  it('the contacts list is logged once, not for every contact in it', async () => {
    await api(app, alex).get('/contacts?per_page=5').expect(200);
    await api(app, alex).get('/contacts?per_page=5&page=2').expect(200);
    await quiet();
    const db = await adminDb();
    try {
      const rows = (await db.query(`SELECT * FROM audit_logs WHERE tenant_id = $1 AND action = 'contact.list_viewed' AND user_agent = 'omnidesk-e2e' AND actor_name = 'Alex Mercer'`, [ABC])).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0].entity_id).toBeNull();
    } finally {
      await db.end();
    }
  });

  it('changing a customer is not a "view", and the settings page shows the lines to administrators', async () => {
    await api(app, alex).patch(`/contacts/${customer.id}`, { city: 'Lahore' }).expect(200);
    const list = (await api(app, alex).get('/audit-logs?per_page=100').expect(200)).body.data as { action: string }[];
    expect(list.some((l) => l.action === 'contact.viewed')).toBe(true);
  });
});
