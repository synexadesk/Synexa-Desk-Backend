import { INestApplication } from '@nestjs/common';
import { InboundService } from '../src/modules/channels/inbound.service';
import { ABC, ABC_INBOX, api, cleanUp, login, startApp } from './helpers';

// Part D (1): Settings → Custom attributes, Automation rules, and Macros
describe('Custom attributes, automations and macros', () => {
  let app: INestApplication;
  let alex: string; // administrator
  let ali: string; // agent
  const customerWrites = (text: string) =>
    app.get(InboundService).receive({ inboxId: ABC_INBOX, tenantId: ABC }, { sourceId: `e2e-auto-${Date.now()}-${Math.random()}`, name: 'E2E Auto Customer', text }) as Promise<any>;
  const messagesOf = async (ticketId: string) => (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body as { kind: string; content: string; sender_name: string }[];

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('custom attributes: administrators only, lists need 2 choices, keys are unique', async () => {
    const reason = { applies_to: 'ticket', display_name: 'E2E Reason', key: 'e2e_reason', value_type: 'list', list_values: ['Late', ' late ', 'Broken'] };
    await api(app, ali).post('/custom-attributes', reason).expect(403);
    await api(app, alex).post('/custom-attributes', { ...reason, list_values: ['Only one'] }).expect(400);
    await api(app, alex).post('/custom-attributes', { ...reason, applies_to: 'contact', key: 'e2e_vip', required_before_solve: true }).expect(400);

    const created = (await api(app, alex).post('/custom-attributes', reason).expect(201)).body;
    expect(created.list_values).toEqual(['Late', 'Broken']); // trimmed, no doubles
    await api(app, alex).post('/custom-attributes', reason).expect(409); // same key again

    const changed = (await api(app, alex).patch(`/custom-attributes/${created.id}`, { description: 'Why it went wrong', required_before_solve: true }).expect(200)).body;
    expect(changed.required_before_solve).toBe(true);
    await api(app, alex).patch(`/custom-attributes/${created.id}`, { key: 'other' }).expect(400); // the key can't change

    const forTickets = (await api(app, ali).get('/custom-attributes?applies_to=ticket').expect(200)).body;
    expect(forTickets.some((a: any) => a.key === 'e2e_reason')).toBe(true);
    expect((await api(app, ali).get('/custom-attributes?applies_to=contact').expect(200)).body.some((a: any) => a.key === 'e2e_reason')).toBe(false);

    // Now required: the ticket can't be solved until it is filled
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Needs a reason' }).expect(201)).body;
    await api(app, alex).patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(400);
    await api(app, alex).patch(`/tickets/${ticket.id}`, { status: 'solved', custom_attributes: { e2e_reason: 'Late' } }).expect(200);
    await api(app, alex).delete(`/custom-attributes/${created.id}`).expect(200);
  });

  it('automation: "a customer writes refund" → label + high priority + a note; other messages are left alone', async () => {
    const label = (await api(app, alex).post('/labels', { title: 'e2e-refund' }).expect(201)).body;
    const rule = {
      name: 'E2E Refund rule',
      event_name: 'message_created',
      match: 'all',
      conditions: [{ attribute: 'message', operator: 'contains', value: 'REFUND' }],
      actions: [
        { type: 'add_label', value: label.id },
        { type: 'set_priority', value: 'high' },
        { type: 'add_note', value: 'E2E check the order before refunding' },
      ],
    };
    await api(app, ali).post('/automations', rule).expect(403); // administrators only
    await api(app, alex).post('/automations', { ...rule, actions: [{ type: 'add_label', value: '00000000-0000-0000-0000-000000000000' }] }).expect(400);
    await api(app, alex).post('/automations', { ...rule, actions: [{ type: 'set_priority', value: 'very' }] }).expect(400);
    await api(app, alex).post('/automations', { ...rule, actions: [{ type: 'explode', value: '' }] }).expect(400);
    await api(app, alex).post('/automations', rule).expect(201);

    const { ticket } = await customerWrites('E2E I want a refund please');
    const after = (await api(app, alex).get(`/tickets/${ticket.id}`)).body;
    expect(after.priority).toBe('high');
    expect(after.ticket_labels.map((l: any) => l.labels.title)).toEqual(['e2e-refund']);
    const messages = await messagesOf(ticket.id);
    expect(messages.some((m) => m.kind === 'note' && m.sender_name === 'Automation "E2E Refund rule"')).toBe(true);
    expect(messages.some((m) => m.kind === 'activity' && m.content === 'Automation "E2E Refund rule" added the label "e2e-refund"')).toBe(true);

    const { ticket: other } = await customerWrites('E2E Where is my parcel?');
    expect((await api(app, alex).get(`/tickets/${other.id}`)).body.priority).toBe('normal');
  });

  it('automation: "ticket created" with "any" conditions assigns a team; a turned-off rule does nothing', async () => {
    const team = (await api(app, alex).post('/teams', { name: 'E2E Returns' }).expect(201)).body;
    const rule = (
      await api(app, alex)
        .post('/automations', {
          name: 'E2E Returns team',
          event_name: 'ticket_created',
          match: 'any',
          conditions: [
            { attribute: 'subject', operator: 'contains', value: 'return' },
            { attribute: 'subject', operator: 'contains', value: 'exchange' },
          ],
          actions: [{ type: 'assign_team', value: team.id }],
        })
        .expect(201)
    ).body;

    const { ticket } = await customerWrites('E2E Can I exchange my shoes?');
    expect((await api(app, alex).get(`/tickets/${ticket.id}`)).body.teams.name).toBe('E2E Returns');

    await api(app, alex).patch(`/automations/${rule.id}`, { enabled: false }).expect(200);
    const { ticket: later } = await customerWrites('E2E I want to return this');
    expect((await api(app, alex).get(`/tickets/${later.id}`)).body.teams).toBeNull();
  });

  it('macros: personal ones are private, public ones are made by administrators, running one acts as you', async () => {
    const actions = [
      { type: 'send_message', value: 'E2E We are checking with the courier' },
      { type: 'set_status', value: 'pending' },
    ];
    await api(app, ali).post('/macros', { name: 'E2E Public by Ali', visibility: 'public', actions }).expect(403);
    const mine = (await api(app, ali).post('/macros', { name: 'E2E Ali courier', actions }).expect(201)).body;
    expect(mine.visibility).toBe('personal');
    expect((await api(app, alex).get('/macros').expect(200)).body.some((m: any) => m.id === mine.id)).toBe(false); // Alex can't see it

    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Macro ticket' }).expect(201)).body;
    await api(app, alex).post(`/macros/${mine.id}/run`, { ticket_id: ticket.id }).expect(403);
    const ran = (await api(app, ali).post(`/macros/${mine.id}/run`, { ticket_id: ticket.id }).expect(200)).body;
    expect(ran.status).toBe('pending');
    const reply = (await messagesOf(ticket.id)).find((m) => m.kind === 'outgoing');
    expect(reply).toMatchObject({ content: 'E2E We are checking with the courier', sender_name: 'Ali Hassan' });

    const shared = (await api(app, alex).post('/macros', { name: 'E2E Solve', visibility: 'public', actions: [{ type: 'resolve', value: '' }] }).expect(201)).body;
    expect((await api(app, ali).get('/macros').expect(200)).body.some((m: any) => m.id === shared.id)).toBe(true);
    await api(app, ali).patch(`/macros/${shared.id}`, { name: 'E2E Mine now' }).expect(403);
    expect((await api(app, ali).post(`/macros/${shared.id}/run`, { ticket_id: ticket.id }).expect(200)).body.status).toBe('solved');
  });
});
