import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { hmac } from '../src/common/security';
import { PlatformConfig } from '../src/common/platform-config';
import { MailService } from '../src/modules/mail/mail.service';
import { telegramWebhookSecret } from '../src/modules/channels/adapters/telegram.adapter';
import { startFakeProvider } from './fake-provider';
import { ABC, adminDb, api, cleanUp, login, startApp } from './helpers';

// Telegram, SMS, Messenger, Instagram, Email and Shopify — each: connect, a message comes in, the reply goes out
describe('Other channels', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;
  let alex: string;

  const http = () => request(app.getHttpServer());
  const newInbox = async (name: string, channel_type: string) =>
    (await api(app, alex).post('/inboxes', { name, channel_type }).expect(201)).body as { id: string; channel_key: string | null };
  const onlyTicket = async (inboxId: string) => {
    const list = (await api(app, alex).get(`/tickets?inbox_id=${inboxId}`).expect(200)).body;
    expect(list.meta.total).toBe(1);
    return list.data[0];
  };
  const reply = async (ticketId: string, content: string) =>
    (await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content }).expect(201)).body;
  const lastCall = (path: string) => [...fake.calls].reverse().find((c) => c.path.endsWith(path))!;

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('Telegram: connect registers our webhook; messages in and out', async () => {
    const inbox = await newInbox('E2E Telegram', 'telegram');
    const res = await api(app, alex).post(`/inboxes/${inbox.id}/connect`, { credentials: { bot_token: '123:e2e' } }).expect(200);
    expect(res.body.inbox).toMatchObject({ channel_key: '777000111', connection_status: 'connected', config: { bot: '@e2e_bot' } });
    expect(lastCall('/setWebhook').body).toEqual({
      url: 'https://e2e.omnidesk.test/webhooks/telegram/777000111',
      secret_token: telegramWebhookSecret('777000111'),
      allowed_updates: ['message'],
    });

    const update = { update_id: 1, message: { message_id: 10, from: { id: 55501, first_name: 'E2E', last_name: 'Tariq' }, chat: { id: 55501, type: 'private' }, date: 1, text: 'Hello bot' } };
    await http().post('/webhooks/telegram/777000111').send(update).expect(401); // no secret
    await http().post('/webhooks/telegram/777000111').set('x-telegram-bot-api-secret-token', telegramWebhookSecret('777000111')).send(update).expect(200);

    const ticket = await onlyTicket(inbox.id);
    expect(ticket.contacts.name).toBe('E2E Tariq');
    const sent = await reply(ticket.id, 'Hi Tariq');
    expect(sent.delivery_status).toBe('sent');
    expect(lastCall('/sendMessage').body).toEqual({ chat_id: '55501', text: 'Hi Tariq' });
  });

  it('SMS (Twilio): signed form posts in, replies out, delivery status back', async () => {
    const inbox = await newInbox('E2E SMS', 'sms');
    const res = await api(app, alex)
      .post(`/inboxes/${inbox.id}/connect`, { credentials: { account_sid: 'AC_e2e', auth_token: 'e2e-twilio-token', phone_number: '+1 555 010 0200' } })
      .expect(200);
    expect(res.body.inbox.channel_key).toBe('+15550100200');
    expect(res.body.webhook_url).toBe('https://e2e.omnidesk.test/webhooks/twilio');

    // Twilio's signature: HMAC-SHA1 of the URL + the sorted form fields, with the auth token
    const sign = (form: Record<string, string>) =>
      hmac('sha1', 'e2e-twilio-token', 'https://e2e.omnidesk.test/webhooks/twilio' + Object.keys(form).sort().map((k) => k + form[k]).join(''), 'base64');
    const sms = { MessageSid: 'SM_e2e_in1', AccountSid: 'AC_e2e', From: '+15550100202', To: '+15550100200', Body: 'Is my order shipped?', NumMedia: '0', SmsStatus: 'received' };

    await http().post('/webhooks/twilio').type('form').set('x-twilio-signature', 'wrong').send(sms).expect(401);
    const ok = await http().post('/webhooks/twilio').type('form').set('x-twilio-signature', sign(sms)).send(sms).expect(200);
    expect(ok.headers['content-type']).toContain('text/xml');

    const ticket = await onlyTicket(inbox.id);
    expect(ticket.contacts.phone).toBe('+15550100202');
    const sent = await reply(ticket.id, 'Yes, it shipped');
    const call = lastCall('/Messages.json');
    expect(call.body).toMatchObject({ To: '+15550100202', From: '+15550100200', Body: 'Yes, it shipped' });
    expect(call.headers.authorization).toBe(`Basic ${Buffer.from('AC_e2e:e2e-twilio-token').toString('base64')}`);

    const delivered = { MessageSid: sent.external_id, AccountSid: 'AC_e2e', From: '+15550100200', To: '+15550100202', MessageStatus: 'delivered' };
    await http().post('/webhooks/twilio').type('form').set('x-twilio-signature', sign(delivered)).send(delivered).expect(200);
    const saved = (await api(app, alex).get(`/tickets/${ticket.id}/messages`)).body.find((m: any) => m.id === sent.id);
    expect(saved.delivery_status).toBe('delivered');
  });

  // Meta signs with the app secret
  const postMeta = (body: object) => {
    const raw = JSON.stringify(body);
    return http().post('/webhooks/meta').set('content-type', 'application/json').set('x-hub-signature-256', `sha256=${hmac('sha256', 'e2e-meta-secret', raw, 'hex')}`).send(raw);
  };

  it("Messenger: the page is subscribed; our own echoed messages are ignored", async () => {
    const inbox = await newInbox('E2E Messenger', 'messenger');
    await api(app, alex).post(`/inboxes/${inbox.id}/connect`, { credentials: { page_id: 'e2e-page-1', page_access_token: 'page-token' } }).expect(200);
    expect(lastCall('/e2e-page-1/subscribed_apps')).toBeDefined();

    await postMeta({
      object: 'page',
      entry: [{ id: 'e2e-page-1', messaging: [
        { sender: { id: 'e2e-psid-1' }, recipient: { id: 'e2e-page-1' }, message: { mid: 'm_e2e_in1', text: 'Hi from Messenger' } },
        { sender: { id: 'e2e-page-1' }, recipient: { id: 'e2e-psid-1' }, message: { mid: 'm_e2e_echo', text: 'our own reply', is_echo: true } },
      ] }],
    }).expect(200);

    const ticket = await onlyTicket(inbox.id);
    const incoming = (await api(app, alex).get(`/tickets/${ticket.id}/messages`)).body.filter((m: any) => m.kind === 'incoming');
    expect(incoming.map((m: any) => m.content)).toEqual(['Hi from Messenger']);

    await reply(ticket.id, 'Hello!');
    const call = lastCall('/graph/me/messages');
    expect(call.body).toMatchObject({ recipient: { id: 'e2e-psid-1' }, message: { text: 'Hello!' } });
    expect(call.headers.authorization).toBe('Bearer page-token');
  });

  it('Instagram: DMs become tickets', async () => {
    const inbox = await newInbox('E2E Instagram', 'instagram');
    const res = await api(app, alex).post(`/inboxes/${inbox.id}/connect`, { credentials: { instagram_account_id: 'e2e-ig-1', page_access_token: 'page-token' } }).expect(200);
    expect(res.body.inbox.config.account).toBe('@e2e_shop');
    await postMeta({ object: 'instagram', entry: [{ id: 'e2e-ig-1', messaging: [{ sender: { id: 'e2e-igsid-1' }, recipient: { id: 'e2e-ig-1' }, message: { mid: 'ig_e2e_in1', text: 'Price of the bag?' } }] }] }).expect(200);
    expect((await onlyTicket(inbox.id)).subject).toBe('Price of the bag?');
  });

  describe('Email', () => {
    let inbox: { id: string; channel_key: string | null };
    const email = (id: string, subject: string, extra: string[] = [], body = 'Hello,\r\nwhere is my order?\r\n\r\nOn Mon, 1 Dec 2026, Shop wrote:\r\n> old text') =>
      [
        'From: E2E Customer <e2e-customer@example.com>',
        `To: ${inbox.channel_key}`,
        `Subject: ${subject}`,
        `Message-ID: <${id}@example.com>`,
        ...extra,
        'Content-Type: text/plain; charset=utf-8',
        '',
        body,
      ].join('\r\n');
    const forward = (raw: string, secret = 'e2e-email-secret') => http().post('/webhooks/email').set('x-synexadesk-secret', secret).send({ raw });

    beforeAll(async () => {
      inbox = await newInbox('E2E Email', 'email');
    });

    it('a new email inbox gets a forwarding address right away', () => {
      expect(inbox.channel_key).toMatch(/^support-[0-9a-f]+@inbound\.omnidesk\.local$/);
    });

    it('forwarded emails become tickets; replies in the thread stay in the same ticket', async () => {
      await forward(email('e2e-mail-1', 'E2E Order question'), 'wrong').expect(401);
      expect((await forward(email('e2e-mail-1', 'E2E Order question')).expect(200)).body.result).toBe('ok');

      const ticket = await onlyTicket(inbox.id);
      expect(ticket.subject).toBe('E2E Order question');
      expect(ticket.contacts).toMatchObject({ name: 'E2E Customer', email: 'e2e-customer@example.com' });
      const first = (await api(app, alex).get(`/tickets/${ticket.id}/messages`)).body.find((m: any) => m.kind === 'incoming');
      expect(first.content).toBe('Hello,\nwhere is my order?'); // the quoted old text is cut off

      // A reply to that email → same ticket
      await forward(email('e2e-mail-2', 'Re: E2E Order question', ['In-Reply-To: <e2e-mail-1@example.com>', 'References: <e2e-mail-1@example.com>'])).expect(200);
      await onlyTicket(inbox.id);

      // Gmail breaks the "On … wrote:" line in two: the quoted old mail must still be cut off
      const wrapped = 'ans me\r\n\r\nOn Thu, Dec 10, 2026 at 10:29 AM Ahmed Abbasi <ahmedabbasi.dev@gmail.com>\r\nwrote:\r\n\r\n> where is my order?\r\n>';
      await forward(email('e2e-mail-4', 'Re: E2E Order question', ['In-Reply-To: <e2e-mail-1@example.com>', 'References: <e2e-mail-1@example.com>'], wrapped)).expect(200);
      const thread = (await api(app, alex).get(`/tickets/${ticket.id}/messages`)).body.filter((m: any) => m.kind === 'incoming');
      expect(thread.map((m: any) => m.content)).toContain('ans me');
    });

    it('settings: passwords are never returned; a reply without SMTP fails with a clear reason', async () => {
      const ticket = await onlyTicket(inbox.id);
      const before = await reply(ticket.id, 'We are checking');
      expect(before.delivery_status).toBe('failed');
      expect(before.content_attributes.error).toContain('email settings');

      await api(app, alex).put(`/inboxes/${inbox.id}/email-settings`, { email_address: 'e2e-support@example.com', smtp_enabled: true }).expect(400);
      const saved = (await api(app, alex).put(`/inboxes/${inbox.id}/email-settings`, { email_address: 'e2e-support@example.com' }).expect(200)).body;
      expect(saved.forward_to_address).toBe(inbox.channel_key);
      expect(saved).not.toHaveProperty('smtp_password_encrypted');
      expect(saved).not.toHaveProperty('imap_password_encrypted');

      const after = await reply(ticket.id, 'Still checking');
      expect(after.delivery_status).toBe('failed');
      expect(after.content_attributes.error).toContain('no SMTP settings');
    });
  });

  describe('Shopify', () => {
    const SHOP = 'e2e-shop.myshopify.com';
    const order = {
      id: 990001,
      name: '#E2E1001',
      email: 'e2e-customer@example.com', // the customer from the email test
      customer: { id: 7001, email: 'e2e-customer@example.com' },
      total_price: '49.99',
      currency: 'USD',
      created_at: '2026-12-01T10:00:00Z',
      line_items: [{ title: 'Black Hoodie', quantity: 2 }],
      fulfillment_status: null,
      fulfillments: [] as object[],
    };
    const webhook = (body: object, id: string, topic = 'orders/create', secret = 'e2e-shopify-secret') => {
      const raw = JSON.stringify(body);
      return http()
        .post('/webhooks/shopify')
        .set('content-type', 'application/json')
        .set('x-shopify-hmac-sha256', hmac('sha256', secret, raw, 'base64'))
        .set('x-shopify-topic', topic)
        .set('x-shopify-shop-domain', SHOP)
        .set('x-shopify-webhook-id', id)
        .send(raw);
    };

    beforeAll(async () => {
      // The keys saved in this database (Super Admin → Settings) must not change what the test signs with
      jest.spyOn(app.get(PlatformConfig), 'shopifyApp').mockResolvedValue({ apiKey: 'e2e-shopify-key', apiSecret: 'e2e-shopify-secret' });
      // As if the shop had installed the app (that step needs the real Shopify)
      const inbox = await newInbox('E2E Shopify', 'shopify');
      const db = await adminDb();
      await db.query(`UPDATE inboxes SET channel_key = $1, connection_status = 'connected' WHERE id = $2`, [SHOP, inbox.id]).finally(() => db.end());
    });

    it('connect gives the Shopify approval page; a bad shop address is refused', async () => {
      const res = await api(app, alex).post('/shopify/connect', { shop: SHOP }).expect(201);
      expect(res.body.install_url).toContain(`https://${SHOP}/admin/oauth/authorize?client_id=e2e-shopify-key`);
      expect(res.body.install_url).toContain(encodeURIComponent('https://e2e.omnidesk.test/shopify/callback'));
      await api(app, alex).post('/shopify/connect', { shop: 'evil.example.com' }).expect(400);
    });

    it('a callback that Shopify did not sign is refused', async () => {
      const res = await http().get(`/shopify/callback?shop=${SHOP}&code=x&state=y&hmac=bad`).expect(302);
      expect(res.headers.location).toBe('http://localhost:3000/settings/inboxes?shopify=error&reason=signature');
    });

    it('the shop domain is also the widget token', async () => {
      await http().get(`/widget/config?token=${SHOP}`).expect(200);
    });

    it('order webhooks are checked and accepted, but OmniDesk keeps no copy of orders', async () => {
      await webhook(order, 'e2e-shopify-1', 'orders/create', 'wrong-secret').expect(401);
      await webhook(order, 'e2e-shopify-1').expect(200);
      await webhook(order, 'e2e-shopify-1').expect(200); // Shopify sends it again

      // Orders are read from Shopify when needed, never kept from a webhook: the panel shows no order of this shop
      // (the store may have a real Shopify connection of another shop: then the panel has a group per email, but none with this order)
      const contact = (await api(app, alex).get('/contacts?search=e2e-customer@example.com').expect(200)).body.data[0];
      const panel = (await api(app, alex).get(`/shopify/orders?contact_id=${contact.id}`).expect(200)).body as { orders?: unknown[] }[];
      expect(panel.flatMap((group) => group.orders ?? [])).toEqual([]);
    });

    it('privacy webhooks: data_request emails the administrators, redact deletes only that customer', async () => {
      const inbox = (await api(app, alex).get('/inboxes').expect(200)).body.find((i: any) => i.channel_key === SHOP);
      const mk = async (name: string, email: string) => {
        const contact = (await api(app, alex).post('/contacts', { name, email }).expect(201)).body;
        const ticket = (await api(app, alex).post('/tickets', { inbox_id: inbox.id, subject: `E2E privacy ${name}`, contact_id: contact.id }).expect(201)).body;
        await api(app, alex).post(`/tickets/${ticket.id}/messages`, { kind: 'outgoing', content: `hello ${name}` }).expect(201);
        return { contact, ticket };
      };
      const gone = await mk('E2E Gone', 'e2e-gone@example.com');
      const stays = await mk('E2E Stays', 'e2e-stays@example.com');
      const customer = { id: 8801, email: 'E2E-Gone@example.com', phone: null }; // Shopify may write the email in other letters

      // Someone with a wrong signature cannot erase anything
      await webhook({ shop_domain: SHOP, customer }, 'e2e-privacy-0', 'customers/redact', 'wrong-secret').expect(401);

      // data_request: one email with the data, to the administrators; nothing is deleted
      const mail = app.get(MailService);
      const before = mail.recent.length;
      await webhook({ shop_domain: SHOP, customer }, 'e2e-privacy-1', 'customers/data_request').expect(200);
      const sent = mail.recent.slice(before);
      expect(sent.length).toBeGreaterThan(0);
      const data = JSON.parse(sent[0].attachments![0].content);
      expect(data.contacts.map((c: any) => c.email)).toEqual(['e2e-gone@example.com']);
      expect(JSON.stringify(data.tickets)).toContain('hello E2E Gone');
      expect(JSON.stringify(data)).not.toContain('E2E Stays');
      await api(app, alex).get(`/tickets/${gone.ticket.id}`).expect(200);

      // redact: the customer, the chats and the messages go; the other customer stays
      await webhook({ shop_domain: SHOP, customer }, 'e2e-privacy-2', 'customers/redact').expect(200);
      await api(app, alex).get(`/contacts/${gone.contact.id}`).expect(404);
      await api(app, alex).get(`/tickets/${gone.ticket.id}`).expect(404);
      await api(app, alex).get(`/contacts/${stays.contact.id}`).expect(200);
      await api(app, alex).get(`/tickets/${stays.ticket.id}`).expect(200);

      // A customer we do not know, or no details at all: nothing happens, no error
      await webhook({ shop_domain: SHOP, customer: { id: 1, email: 'nobody@example.com' } }, 'e2e-privacy-3', 'customers/redact').expect(200);
      await webhook({ shop_domain: SHOP }, 'e2e-privacy-4', 'customers/redact').expect(200);
      await api(app, alex).get(`/contacts/${stays.contact.id}`).expect(200);

      // shop/redact: the chats of this Shopify shop go, other inboxes are not touched
      const emailTicket = (await api(app, alex).get('/tickets?search=E2E').expect(200)).body.data.find((t: any) => t.inbox_id !== inbox.id);
      // ... and it removes only the connection of THIS shop. The store may already have a real Shopify connection of another shop (the dev store does): it must survive.
      const db = await adminDb();
      const connection = async () => (await db.query(`SELECT settings->>'shop' AS shop FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [ABC])).rows[0]?.shop as string | undefined;
      const saved = (await db.query(`SELECT settings, credentials_encrypted, connected_by, connected_at FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [ABC])).rows[0];
      try {
        if (!saved) await db.query(`INSERT INTO integrations (tenant_id, app_id, settings) VALUES ($1, 'shopify', '{"shop": "other-shop.myshopify.com"}')`, [ABC]);
        const other = await connection();
        expect(other).not.toBe(SHOP);
        await webhook({ shop_domain: SHOP }, 'e2e-privacy-5', 'shop/redact').expect(200);
        expect(await connection()).toBe(other); // another shop's connection is still there

        await db.query(`UPDATE integrations SET settings = settings || jsonb_build_object('shop', $2::text) WHERE tenant_id = $1 AND app_id = 'shopify'`, [ABC, SHOP]); // now it is this shop's
        await webhook({ shop_domain: SHOP }, 'e2e-privacy-6', 'shop/redact').expect(200);
        expect(await connection()).toBeUndefined(); // this shop's connection is gone
      } finally {
        await db.query(`DELETE FROM integrations WHERE tenant_id = $1 AND app_id = 'shopify'`, [ABC]);
        if (saved) await db.query(`INSERT INTO integrations (tenant_id, app_id, settings, credentials_encrypted, connected_by, connected_at) VALUES ($1, 'shopify', $2::jsonb, $3, $4, $5)`, [ABC, JSON.stringify(saved.settings), saved.credentials_encrypted, saved.connected_by, saved.connected_at]);
        await db.end();
      }
      await api(app, alex).get(`/tickets/${stays.ticket.id}`).expect(404);
      await api(app, alex).get(`/contacts/${stays.contact.id}`).expect(404);
      if (emailTicket) await api(app, alex).get(`/tickets/${emailTicket.id}`).expect(200);
    });
  });
});
