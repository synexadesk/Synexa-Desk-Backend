import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { Client } from 'pg';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { setUpApp } from '../src/app-setup';
import { AppModule } from '../src/app.module';

// Demo data from database/seeds/001_demo_data.sql
export const ABC = '11111111-1111-1111-1111-111111111111'; // ABC Fashion
export const ACME = '22222222-2222-2222-2222-222222222222'; // Acme Retail
export const PASSWORD = 'password123';
export const ALEX_MEMBER = 'b1000000-0000-0000-0000-000000000001'; // ABC administrator
export const ALI_MEMBER = 'b1000000-0000-0000-0000-000000000002'; // ABC agent
export const ABC_INBOX = 'e1000000-0000-0000-0000-000000000001';
export const ABC_COMPANY = 'c9000000-0000-0000-0000-000000000001';
export const ORDER_BOT = 'd1000000-0000-0000-0000-000000000002'; // assistant with review mode, reviewer = Alex

// Test logins use this browser name, so their sessions can be removed afterwards
export const TEST_AGENT = 'omnidesk-e2e';

/** Starts the whole API on a free port (same modules, guards, filters and sockets as the real server) */
export async function startApp() {
  await cleanUp(); // leftovers of a run that was cut off (e.g. the internet dropped) would break this one
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
  setUpApp(app);
  await app.listen(0, '127.0.0.1');
  return app;
}

/** http://127.0.0.1:<port> of a started app */
export function baseUrl(app: INestApplication) {
  return `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
}

/** An agent's live connection (Socket.io), ready to receive events */
export async function agentSocket(app: INestApplication, token: string, store = ABC) {
  const socket = io(baseUrl(app), { auth: { token, store }, transports: ['websocket'], forceNew: true });
  await waitFor(socket, 'ready');
  return socket;
}

/**
 * Waits for one socket event (that matches). Start waiting BEFORE doing the thing that sends it:
 *   const live = waitFor(socket, 'message.created');  await doSomething();  const message = await live;
 */
export function waitFor<T = any>(socket: Socket, event: string, match: (data: T) => boolean = () => true, ms = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No "${event}" event within ${ms / 1000}s`)), ms);
    const listener = (data: T) => {
      if (!match(data)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(data);
    };
    socket.on(event, listener);
  });
}

/** Logs in and returns the access token */
export async function login(app: INestApplication, email: string) {
  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .set('user-agent', TEST_AGENT)
    .send({ email, password: PASSWORD })
    .expect(200);
  return res.body.access_token as string;
}

/** A tiny client that sends the token and the store header:  api(app, token).get('/tickets') */
export function api(app: INestApplication, token: string, store = ABC) {
  const server = app.getHttpServer();
  const auth = (req: request.Test) => req.set('authorization', `Bearer ${token}`).set('x-tenant-id', store).set('user-agent', TEST_AGENT);
  return {
    get: (url: string) => auth(request(server).get(url)),
    post: (url: string, body: object = {}) => auth(request(server).post(url)).send(body),
    patch: (url: string, body: object = {}) => auth(request(server).patch(url)).send(body),
    put: (url: string, body: object = {}) => auth(request(server).put(url)).send(body),
    delete: (url: string) => auth(request(server).delete(url)),
  };
}

/** Admin database connection (skips store isolation). Only for preparing and cleaning test rows. */
export async function adminDb() {
  const db = new Client({ connectionString: process.env.DIRECT_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  return db;
}

/**
 * Everything the tests create is named "E2E …" / "e2e-…", so it can always be removed,
 * even when a test failed half way.
 */
export async function cleanUp() {
  const db = await adminDb();
  try {
    // Audit log lines written by the tests (they all call the API as TEST_AGENT)
    await db.query(`DELETE FROM audit_logs WHERE user_agent = $1`, [TEST_AGENT]);
    // Test comments (their ids start with e2e-) and what was done with them
    await db.query(`DELETE FROM audit_logs WHERE entity_type = 'comment' AND entity_id IN (SELECT id FROM social_comments WHERE external_id LIKE 'e2e-%')`);
    await db.query(`DELETE FROM social_posts WHERE external_id LIKE 'e2e-%'`);
    // Tickets in test inboxes (their subject is the customer's first message), and their customers
    const testInboxes = `SELECT id FROM inboxes WHERE name LIKE 'E2E %'`;
    await db.query(`DELETE FROM captain_runs WHERE ticket_id IN (SELECT id FROM tickets WHERE subject LIKE 'E2E %' OR inbox_id IN (${testInboxes}))`);
    await db.query(`DELETE FROM captain_runs WHERE assistant_id IN (SELECT id FROM captain_assistants WHERE name LIKE 'E2E %')`);
    await db.query(`DELETE FROM tickets WHERE subject LIKE 'E2E %' OR inbox_id IN (${testInboxes})`);
    await db.query(`DELETE FROM webhook_events WHERE inbox_id IN (${testInboxes}) OR external_id LIKE '%e2e%'`);
    await db.query(`DELETE FROM contacts WHERE id IN (SELECT contact_id FROM contact_identities WHERE inbox_id IN (${testInboxes}))`);
    await db.query(`DELETE FROM contacts WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM companies WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM labels WHERE title LIKE 'e2e-%'`);
    await db.query(`DELETE FROM captain_faqs WHERE question LIKE 'E2E %'`);
    await db.query(`DELETE FROM captain_documents WHERE name LIKE 'E2E %' OR url LIKE '%e2e%'`);
    await db.query(`DELETE FROM captain_tools WHERE name LIKE 'e2e_%' OR name LIKE 'E2E %'`);
    await db.query(`DELETE FROM captain_assistants WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM canned_responses WHERE short_code LIKE 'e2e-%'`);
    await db.query(`DELETE FROM teams WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM sla_policies WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM automation_rules WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM macros WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM webhooks WHERE url LIKE '%e2e%'`);
    await db.query(`DELETE FROM dashboard_apps WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM platform_banners WHERE message LIKE 'E2E %'`);
    await db.query(`DELETE FROM custom_roles WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM assignment_policies WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM segments WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM data_imports WHERE file_name LIKE 'e2e-%'`);
    await db.query(`DELETE FROM inboxes WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM custom_attribute_definitions WHERE key LIKE 'e2e_%'`);
    await db.query(`DELETE FROM users WHERE email LIKE 'e2e-%@example.com'`);
    await db.query(`DELETE FROM tenants WHERE name LIKE 'E2E %'`); // Super Admin test stores (everything inside goes with them)
    await db.query(`DELETE FROM agent_bots WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM platform_apps WHERE name LIKE 'E2E %'`);
    await db.query(`DELETE FROM user_sessions WHERE device = $1`, [TEST_AGENT]);
    // Ticket numbers continue after the highest ticket that is left
    await db.query(`UPDATE tenants t SET last_ticket_number = coalesce((SELECT max(number) FROM tickets WHERE tenant_id = t.id), 1000)`);
  } finally {
    await db.end();
  }
}
