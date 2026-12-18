import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { encryptSecrets } from '../src/common/security';
import { env } from '../src/config/env';
import { FAKE_PROVIDER_URL, startFakeProvider } from './fake-provider';
import { ABC, ACME, adminDb, cleanUp, ORDER_BOT, startApp } from './helpers';

describe('Internal AI API (/internal/ai/*)', () => {
  let app: INestApplication;
  let fake: Awaited<ReturnType<typeof startFakeProvider>>;

  let inboxId: string;
  let noAssistantInboxId: string;
  let contactId: string;
  let unverifiedContactId: string;
  let ticketId: string;
  let unverifiedTicketId: string;
  let noAssistantTicketId: string;
  let parcelToolId: string;
  let longToolId: string;
  let privateToolId: string;
  let verifiedOnlyToolId: string;

  const postInternal = (path: string, body: object, token: string | null = env.serviceToken) => {
    const req = request(app.getHttpServer()).post(`/internal/ai/${path}`).send(body);
    return token === null ? req : req.set('x-service-token', token);
  };

  beforeAll(async () => {
    fake = await startFakeProvider();
    app = await startApp();

    const db = await adminDb();
    try {
      inboxId = (
        await db.query(
          `INSERT INTO inboxes (tenant_id, name, channel_type, assistant_id)
           VALUES ($1, 'E2E Internal AI Inbox', 'whatsapp', $2) RETURNING id`,
          [ABC, ORDER_BOT],
        )
      ).rows[0].id;

      noAssistantInboxId = (
        await db.query(
          `INSERT INTO inboxes (tenant_id, name, channel_type, assistant_id)
           VALUES ($1, 'E2E No AI Inbox', 'web', NULL) RETURNING id`,
          [ABC],
        )
      ).rows[0].id;

      contactId = (
        await db.query(
          `INSERT INTO contacts (tenant_id, name, email, phone, custom_attributes)
           VALUES ($1, 'E2E AI Contact', 'e2e-ai@example.com', '+923001234567', '{"email_verified": true}') RETURNING id`,
          [ABC],
        )
      ).rows[0].id;

      unverifiedContactId = (
        await db.query(
          `INSERT INTO contacts (tenant_id, name, email, phone, custom_attributes)
           VALUES ($1, 'E2E Unverified Contact', 'e2e-unverified@example.com', '+923009998888', '{}') RETURNING id`,
          [ABC],
        )
      ).rows[0].id;

      ticketId = (
        await db.query(
          `INSERT INTO tickets (tenant_id, number, inbox_id, contact_id, subject, status, assigned_to_ai)
           VALUES ($1, 8801, $2, $3, 'E2E AI Order Question', 'open', true) RETURNING id`,
          [ABC, inboxId, contactId],
        )
      ).rows[0].id;

      unverifiedTicketId = (
        await db.query(
          `INSERT INTO tickets (tenant_id, number, inbox_id, contact_id, subject, status, assigned_to_ai)
           VALUES ($1, 8802, $2, $3, 'E2E AI Unverified', 'open', true) RETURNING id`,
          [ABC, inboxId, unverifiedContactId],
        )
      ).rows[0].id;

      noAssistantTicketId = (
        await db.query(
          `INSERT INTO tickets (tenant_id, number, inbox_id, contact_id, subject, status, assigned_to_ai)
           VALUES ($1, 8803, $2, $3, 'E2E No Assistant Ticket', 'open', false) RETURNING id`,
          [ABC, noAssistantInboxId, contactId],
        )
      ).rows[0].id;

      const encryptedAuth = encryptSecrets({ token: 'e2e-tool-secret' });
      parcelToolId = (
        await db.query(
          `INSERT INTO captain_tools (tenant_id, assistant_id, name, description, method, endpoint_url, auth_type, auth_config_encrypted)
           VALUES ($1, $2, 'e2e_parcel_tool', 'Track parcel', 'POST', 'https://fake-provider.e2e.test/captain-tool/parcel', 'bearer', $3) RETURNING id`,
          [ABC, ORDER_BOT, encryptedAuth],
        )
      ).rows[0].id;

      longToolId = (
        await db.query(
          `INSERT INTO captain_tools (tenant_id, assistant_id, name, description, method, endpoint_url)
           VALUES ($1, $2, 'e2e_long_tool', 'Long response', 'GET', 'https://fake-provider.e2e.test/captain-tool/long') RETURNING id`,
          [ABC, ORDER_BOT],
        )
      ).rows[0].id;

      privateToolId = (
        await db.query(
          `INSERT INTO captain_tools (tenant_id, assistant_id, name, description, method, endpoint_url)
           VALUES ($1, $2, 'e2e_private_tool', 'Private IP', 'POST', 'https://127.0.0.1/secret') RETURNING id`,
          [ABC, ORDER_BOT],
        )
      ).rows[0].id;

      verifiedOnlyToolId = (
        await db.query(
          `INSERT INTO captain_tools (tenant_id, assistant_id, name, description, method, endpoint_url, require_email_verification)
           VALUES ($1, $2, 'e2e_verified_tool', 'Verified only', 'POST', 'https://fake-provider.e2e.test/captain-tool/parcel', true) RETURNING id`,
          [ABC, ORDER_BOT],
        )
      ).rows[0].id;
    } finally {
      await db.end();
    }
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
    await fake.close();
    await cleanUp();
  });

  it('refuses missing token, wrong token, and empty SERVICE_TOKEN with 401', async () => {
    const payload = { store_id: ABC, ticket_id: ticketId };
    await postInternal('contacts', payload, null).expect(401);
    await postInternal('contacts', payload, 'wrong-token').expect(401);

    const saved = env.serviceToken;
    env.serviceToken = '';
    try {
      await postInternal('contacts', payload, '').expect(401);
      await postInternal('contacts', payload, saved).expect(401);
    } finally {
      env.serviceToken = saved;
    }
  });

  it('refuses cross-store ticket access and inboxes without an assistant', async () => {
    const acmeTicket = '72000000-0000-0000-0000-000000000001';
    await postInternal('contacts', { store_id: ABC, ticket_id: acmeTicket }).expect(404);
    await postInternal('contacts', { store_id: ABC, ticket_id: noAssistantTicketId }).expect(403);
  });

  it('returns safe contact fields, adds label, and hands off to an agent', async () => {
    const contactRes = await postInternal('contacts', { store_id: ABC, ticket_id: ticketId }).expect(200);
    expect(contactRes.body).toEqual({
      id: contactId,
      name: 'E2E AI Contact',
      email: 'e2e-ai@example.com',
      phone: '+923001234567',
      email_verified: true,
    });

    const labelRes = await postInternal('labels', { store_id: ABC, ticket_id: ticketId, label: 'e2e-ai-vip' }).expect(200);
    expect(labelRes.body).toMatchObject({ ok: true, title: 'e2e-ai-vip' });

    const handoffRes = await postInternal('handoff', { store_id: ABC, ticket_id: ticketId, reason: 'Needs refund check' }).expect(200);
    expect(handoffRes.body).toMatchObject({ ok: true, ticket_id: ticketId });

    const db = await adminDb();
    try {
      const row = (await db.query(`SELECT assigned_to_ai FROM tickets WHERE id = $1`, [ticketId])).rows[0];
      expect(row.assigned_to_ai).toBe(false);
    } finally {
      await db.end();
    }
  });

  it('runs store tools via fake provider, enforces email verification and url check, and truncates long output', async () => {
    const origFetch = global.fetch;
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://fake-provider.e2e.test/')) {
        return origFetch(url.replace('https://fake-provider.e2e.test', FAKE_PROVIDER_URL), init);
      }
      return origFetch(input, init);
    });

    try {
      const runRes = await postInternal('tools/run', {
        store_id: ABC,
        ticket_id: ticketId,
        contact_id: contactId,
        tool_id: parcelToolId,
        arguments: { code: 'PK-42' },
      }).expect(200);

      expect(runRes.body.ok).toBe(true);
      expect(JSON.parse(runRes.body.result)).toEqual({ tracking: 'In transit', code: 'PK-42' });

      const longRes = await postInternal('tools/run', {
        store_id: ABC,
        ticket_id: ticketId,
        tool_id: longToolId,
      }).expect(200);
      expect(longRes.body.result.length).toBeLessThanOrEqual(1500);

      await postInternal('tools/run', {
        store_id: ABC,
        ticket_id: unverifiedTicketId,
        tool_id: verifiedOnlyToolId,
      }).expect(403);

      env.allowPrivateWebhookUrls = false;
      try {
        await postInternal('tools/run', {
          store_id: ABC,
          ticket_id: ticketId,
          tool_id: privateToolId,
        }).expect(400);
      } finally {
        env.allowPrivateWebhookUrls = true;
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
