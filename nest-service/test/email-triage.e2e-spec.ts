import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { env } from '../src/config/env';
import { CaptainService } from '../src/modules/captain/captain.service';
import { InboundService } from '../src/modules/channels/inbound.service';
import { ABC, api, cleanUp, login, startApp } from './helpers';

// Email triage: new emails the AI is sure about get a label (and are closed in "close" mode); real customers are left alone
describe('Email triage', () => {
  let app: INestApplication;
  let alex: string;
  let fakeAi: http.Server;
  let verdict = { category: 'spam', confidence: 0.95 };
  const asked: any[] = [];
  let seq = 0;

  const newInbox = async (mode: 'off' | 'label' | 'close') => {
    const inbox = (await api(app, alex).post('/inboxes', { name: `E2E Triage ${mode}`, channel_type: 'email', email_triage_mode: mode }).expect(201)).body;
    return inbox.id as string;
  };
  const mail = async (inboxId: string, text: string, from = 'e2e-triage@example.com') => {
    const { ticket } = (await app.get(InboundService).receive({ inboxId, tenantId: ABC }, { externalId: `e2e-triage-${++seq}`, sourceId: from, name: 'E2E Triage Sender', text, subject: 'E2E triage mail' } as any)) as any;
    await app.get(CaptainService).whenIdle();
    return (await api(app, alex).get(`/tickets/${ticket.id}`).expect(200)).body;
  };
  const titles = (ticket: any): string[] => ticket.ticket_labels.map((l: any) => l.labels.title);

  beforeAll(async () => {
    fakeAi = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        asked.push({ url: req.url, token: req.headers['x-service-token'], body: JSON.parse(raw || '{}') });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(verdict));
      });
    });
    await new Promise<void>((resolve) => fakeAi.listen(0, '127.0.0.1', resolve));
    Object.assign(env, { aiServiceUrl: `http://127.0.0.1:${(fakeAi.address() as AddressInfo).port}`, serviceToken: 'e2e-service-token' });
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await new Promise((resolve) => fakeAi.close(resolve));
    await cleanUp();
  });

  it('the mode can only be off, label or close', async () => {
    await api(app, alex).post('/inboxes', { name: 'E2E Triage bad', channel_type: 'email', email_triage_mode: 'delete' }).expect(400);
  });

  it('label mode: a sure spam mail gets the label and a note, and stays open', async () => {
    const ticket = await mail(await newInbox('label'), 'Buy cheap SEO services now!!!');
    expect(titles(ticket)).toContain('spam');
    expect(ticket.status).not.toBe('closed');
    expect(asked[asked.length - 1]).toMatchObject({ url: '/v1/triage', token: 'e2e-service-token', body: { subject: 'E2E triage mail' } });
    const notes = (await api(app, alex).get(`/tickets/${ticket.id}/messages`).expect(200)).body.filter((m: any) => m.kind === 'activity').map((m: any) => m.content);
    expect(notes.some((n: string) => n.includes('AI triage') && n.includes('95%'))).toBe(true);
  });

  it('close mode: not-support mail gets "non-support-related" and is closed', async () => {
    verdict = { category: 'non_support', confidence: 0.9 };
    const ticket = await mail(await newInbox('close'), 'Your supplier invoice');
    expect(titles(ticket)).toContain('non-support-related');
    expect(ticket.status).toBe('closed');
  });

  it('a low confidence or a real support mail is left alone', async () => {
    const inboxId = await newInbox('close');
    verdict = { category: 'spam', confidence: 0.6 };
    expect(titles(await mail(inboxId, 'maybe spam'))).not.toContain('spam');
    verdict = { category: 'support', confidence: 0.99 };
    const real = await mail(inboxId, 'Where is my order?');
    expect(titles(real)).toEqual([]);
    expect(real.status).not.toBe('closed');
  });

  it('mode off does not even ask the AI', async () => {
    verdict = { category: 'spam', confidence: 0.99 };
    const triageCalls = () => asked.filter((a) => a.url === '/v1/triage').length; // the priority call (/v1/priority) is another feature
    const before = triageCalls();
    const ticket = await mail(await newInbox('off'), 'spam but triage is off');
    expect(titles(ticket)).not.toContain('spam');
    expect(triageCalls()).toBe(before);
  });
});
