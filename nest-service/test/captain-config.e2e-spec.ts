import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { env } from '../src/config/env';
import { ABC, ACME, ALEX_MEMBER, api, cleanUp, login, startApp } from './helpers';

jest.setTimeout(60_000);

describe('Captain Config API (Phase 10)', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  const prevAiUrl = env.aiServiceUrl;

  beforeAll(async () => {
    env.aiServiceUrl = '';
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
  });

  afterAll(async () => {
    env.aiServiceUrl = prevAiUrl;
    await cleanUp();
    await app.close();
  });

  it('manages assistants, inbox links, rules, and scenarios with admin & tenant guards', async () => {
    // Agents cannot create assistants
    await api(app, ali).post('/captain/assistants', { name: 'E2E Blocked' }).expect(403);

    const created = await api(app, alex)
      .post('/captain/assistants', {
        name: 'E2E Config Assistant',
        description: 'Handles order & return questions',
        product_name: 'ABC Apparel',
      })
      .expect(201);

    const assistantId = created.body.id as string;
    expect(created.body.name).toBe('E2E Config Assistant');

    // Tenant isolation: ACME cannot read or edit ABC's assistant
    await api(app, alex, ACME).get(`/captain/assistants/${assistantId}`).expect(404);
    await api(app, alex, ACME).patch(`/captain/assistants/${assistantId}`, { name: 'Hijack' }).expect(404);

    // Update settings + reviewer
    const updated = await api(app, alex)
      .patch(`/captain/assistants/${assistantId}`, {
        schedule: 'business_hours',
        review_enabled: true,
        reviewer_member_id: ALEX_MEMBER,
        audience_mode: 'specific',
        audience_match: 'any',
        audience_conditions: [{ id: 'c1', attribute: 'city', operator: 'equal_to', value: 'Lahore' }],
      })
      .expect(200);
    expect(updated.body.schedule).toBe('business_hours');
    expect(updated.body.reviewer_member_id).toBe(ALEX_MEMBER);

    // Attach & detach inbox
    const inbox = await api(app, alex)
      .post('/inboxes', { name: 'E2E Assistant Inbox', channel_type: 'web' })
      .expect(201);
    const attached = await api(app, alex)
      .post(`/captain/assistants/${assistantId}/inboxes`, { inbox_id: inbox.body.id })
      .expect(201);
    expect(attached.body.assistant_id).toBe(assistantId);

    const detached = await api(app, alex)
      .delete(`/captain/assistants/${assistantId}/inboxes/${inbox.body.id}`)
      .expect(200);
    expect(detached.body.assistant_id).toBeNull();

    // Rules CRUD + reorder
    const r1 = await api(app, alex)
      .post(`/captain/assistants/${assistantId}/rules`, { kind: 'guardrail', content: 'Rule A' })
      .expect(201);
    const r2 = await api(app, alex)
      .post(`/captain/assistants/${assistantId}/rules`, { kind: 'guardrail', content: 'Rule B' })
      .expect(201);

    const reorderedRules = await api(app, alex)
      .put(`/captain/assistants/${assistantId}/rules/reorder`, {
        kind: 'guardrail',
        rule_ids: [r2.body.id, r1.body.id],
      })
      .expect(200);
    expect(reorderedRules.body.map((r: { id: string }) => r.id)).toEqual([r2.body.id, r1.body.id]);

    await api(app, alex)
      .patch(`/captain/assistants/${assistantId}/rules/${r1.body.id}`, { content: 'Rule A updated' })
      .expect(200);
    await api(app, alex).delete(`/captain/assistants/${assistantId}/rules/${r2.body.id}`).expect(200);

    // Scenarios CRUD + reorder
    const s1 = await api(app, alex)
      .post(`/captain/assistants/${assistantId}/scenarios`, {
        title: 'Returns',
        description: 'Return request',
        instruction: 'Guide through 7-day exchange',
      })
      .expect(201);
    const s2 = await api(app, alex)
      .post(`/captain/assistants/${assistantId}/scenarios`, {
        title: 'VIP',
        description: 'VIP shopper',
        instruction: 'Apply VIP care',
      })
      .expect(201);

    await api(app, alex)
      .patch(`/captain/assistants/${assistantId}/scenarios/${s1.body.id}`, { enabled: false })
      .expect(200);

    const reorderedScenarios = await api(app, alex)
      .put(`/captain/assistants/${assistantId}/scenarios/reorder`, {
        scenario_ids: [s2.body.id, s1.body.id],
      })
      .expect(200);
    expect(reorderedScenarios.body.map((s: { id: string }) => s.id)).toEqual([s2.body.id, s1.body.id]);

    await api(app, alex).delete(`/captain/assistants/${assistantId}/scenarios/${s2.body.id}`).expect(200);

    // Agents can read list/detail
    const listRes = await api(app, ali).get('/captain/assistants').expect(200);
    expect(listRes.body.some((a: { id: string }) => a.id === assistantId)).toBe(true);

    // Delete assistant
    await api(app, alex).delete(`/captain/assistants/${assistantId}`).expect(200);
    await api(app, alex).get(`/captain/assistants/${assistantId}`).expect(404);
  });

  it('encrypts tool secrets, enforces URL safety, and supports test connection', async () => {
    const asst = await api(app, alex)
      .post('/captain/assistants', { name: 'E2E Tools Assistant' })
      .expect(201);
    const assistantId = asst.body.id as string;

    // Non-https URL rejected
    await api(app, alex)
      .post('/captain/tools', {
        assistant_id: assistantId,
        name: 'e2e_bad_http',
        method: 'GET',
        endpoint_url: 'http://api.example.com/orders',
      })
      .expect(400);

    // Private IP rejected when allowPrivateWebhookUrls is false
    const prevAllowPrivate = env.allowPrivateWebhookUrls;
    env.allowPrivateWebhookUrls = false;
    try {
      await api(app, alex)
        .post('/captain/tools', {
          assistant_id: assistantId,
          name: 'e2e_bad_private',
          method: 'GET',
          endpoint_url: 'https://127.0.0.1/secret',
        })
        .expect(400);
    } finally {
      env.allowPrivateWebhookUrls = prevAllowPrivate;
    }

    // Create encrypted bearer tool
    const created = await api(app, alex)
      .post('/captain/tools', {
        assistant_id: assistantId,
        name: 'e2e_order_lookup',
        description: 'Look up order status',
        method: 'GET',
        endpoint_url: 'https://93.184.216.34/orders/{{order_id}}',
        auth_type: 'bearer',
        auth_config: { token: 'super-secret-bearer-token' },
        parameters: [{ name: 'order_id', type: 'string', description: 'Order ID', required: true }],
      })
      .expect(201);

    expect(created.body.has_key).toBe(true);
    expect(created.body.auth_config_encrypted).toBeUndefined();
    expect(JSON.stringify(created.body)).not.toContain('super-secret-bearer-token');

    const toolId = created.body.id as string;

    // Edit without re-sending auth_config keeps has_key = true
    const patched = await api(app, alex)
      .patch(`/captain/tools/${toolId}`, { description: 'Updated description' })
      .expect(200);
    expect(patched.body.has_key).toBe(true);
    expect(JSON.stringify(patched.body)).not.toContain('super-secret-bearer-token');

    // Test endpoint executes with decrypted Bearer header (mocking global fetch so no external call needed)
    let capturedAuth = '';
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedAuth = headers.authorization ?? '';
      return new Response(JSON.stringify({ order: '101', status: 'shipped' }), {
        status: 200,
        statusText: 'OK',
      });
    });

    try {
      const testRes = await api(app, alex)
        .post(`/captain/tools/${toolId}/test`, { params: { order_id: '101' } })
        .expect(200);
      expect(testRes.body.ok).toBe(true);
      expect(testRes.body.status).toBe(200);
      expect(testRes.body.preview).toContain('shipped');
      expect(capturedAuth).toBe('Bearer super-secret-bearer-token');
    } finally {
      fetchSpy.mockRestore();
    }

    await api(app, alex).delete(`/captain/tools/${toolId}`).expect(200);
  });

  it('manages FAQs, suggestion approve/reject, document uploads, and summary', async () => {
    const asst = await api(app, alex)
      .post('/captain/assistants', { name: 'E2E Knowledge Assistant' })
      .expect(201);
    const assistantId = asst.body.id as string;

    // Approved FAQ CRUD
    const faq = await api(app, alex)
      .post('/captain/faqs', {
        assistant_id: assistantId,
        question: 'E2E What is your return window?',
        answer: '7 days from delivery.',
      })
      .expect(201);
    expect(faq.body.status).toBe('approved');

    // Pending suggestion -> approve
    const pendingApprove = await api(app, alex)
      .post('/captain/faqs', {
        assistant_id: assistantId,
        question: 'E2E Pending Q1',
        answer: 'Pending A1',
        status: 'pending',
        source_type: 'conversation',
      })
      .expect(201);
    const approved = await api(app, alex)
      .post(`/captain/faqs/${pendingApprove.body.id}/approve`, { answer: 'Approved edited A1' })
      .expect(200);
    expect(approved.body.status).toBe('approved');
    expect(approved.body.answer).toBe('Approved edited A1');

    // Pending suggestion -> reject
    const pendingReject = await api(app, alex)
      .post('/captain/faqs', {
        assistant_id: assistantId,
        question: 'E2E Pending Q2',
        answer: 'Pending A2',
        status: 'pending',
        source_type: 'conversation',
      })
      .expect(201);
    await api(app, alex).post(`/captain/faqs/${pendingReject.body.id}/reject`, {}).expect(200);

    // Document URL + multipart .txt upload
    const urlDoc = await api(app, alex)
      .post('/captain/documents', {
        assistant_id: assistantId,
        name: 'E2E Shipping Guide',
        source_type: 'url',
        url: 'https://example.com/e2e-shipping',
      })
      .expect(201);
    expect(urlDoc.body.sync_status).toBe('needs_update');

    const uploadRes = await request(app.getHttpServer())
      .post('/captain/documents/upload')
      .set('authorization', `Bearer ${alex}`)
      .set('x-tenant-id', ABC)
      .field('assistant_id', assistantId)
      .field('name', 'E2E Policy Text')
      .attach('file', Buffer.from('Returns accepted within 7 days.'), 'e2e-policy.txt')
      .expect(201);
    expect(uploadRes.body.source_type).toBe('text');
    expect(uploadRes.body.content).toContain('Returns accepted within 7 days');

    // Summary reflects approved & pending FAQs + documents + budget
    const summary = await api(app, ali)
      .get(`/captain/summary?assistant_id=${assistantId}&range=last_7_days`)
      .expect(200);
    expect(summary.body.knowledge.approved_faqs).toBe(2);
    expect(summary.body.knowledge.pending_faqs).toBe(0);
    expect(summary.body.knowledge.documents).toBe(2);
    expect(typeof summary.body.tokens.budget).toBe('number');
    expect(Array.isArray(summary.body.trend)).toBe(true);
  });
});
