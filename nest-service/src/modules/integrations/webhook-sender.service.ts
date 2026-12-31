import { Injectable, Logger } from '@nestjs/common';
import { webhooks } from '@prisma/client';
import { isAllowedOutgoingUrl } from '../../common/public-url';
import { decryptSecrets, hmac } from '../../common/security';
import { TicketEvent, TicketEventName, TicketEvents } from '../../common/ticket-events';
import { DatabaseService, Tx } from '../../database/database.service';
import { TICKET_VIEW } from '../tickets/tickets.service';

// Our events → the webhook event names a store picks (customer messages and agent replies are both "message_created")
const WEBHOOK_EVENT: Partial<Record<TicketEventName, string>> = {
  ticket_created: 'ticket_created',
  ticket_updated: 'ticket_updated',
  ticket_solved: 'ticket_solved',
  message_created: 'message_created',
  reply_created: 'message_created',
};

/**
 * Settings → Integrations → Webhooks: sends events to the store's own server.
 *   POST <url>   { event, store_id, sent_at, ticket | message + ticket | contact }
 *   headers      x-synexadesk-event: ticket_created
 *                x-synexadesk-signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>
 * Sent in the background (a slow server never slows the agent down). Each webhook remembers its
 * last result. No retries yet: that comes with the queue (BullMQ).
 */
@Injectable()
export class WebhookSender {
  private readonly log = new Logger('Webhooks');

  constructor(
    private readonly db: DatabaseService,
    events: TicketEvents,
  ) {
    events.listen(async (name, event) => {
      void this.onTicketEvent(name, event);
    });
    events.listenToContacts(async ({ tenantId, contactId }) => {
      void this.send(tenantId, 'contact_created', (tx) => contactData(tx, contactId));
    });
  }

  /** "Send test" in Settings: a small test event, right now; returns the result ("200 OK" / "Error: …") */
  sendTest(tenantId: string, hook: webhooks) {
    return this.post(tenantId, hook, { event: 'test', store_id: tenantId, sent_at: new Date().toISOString(), text: 'A test from Synexa Desk' });
  }

  private async onTicketEvent(name: TicketEventName, event: TicketEvent) {
    const eventName = WEBHOOK_EVENT[name];
    if (!eventName) return;
    await this.send(event.tenantId, eventName, (tx) =>
      eventName === 'message_created' && event.message ? messageData(tx, event.message.id) : ticketData(tx, event.ticketId),
    );
  }

  /** One event → every webhook of the store that asked for it */
  private async send(tenantId: string, eventName: string, load: (tx: Tx) => Promise<object | null>) {
    try {
      const { hooks, data } = await this.db.forTenant(tenantId, async (tx) => {
        const hooks = await tx.webhooks.findMany({ where: { events: { has: eventName } } });
        return { hooks, data: hooks.length ? await load(tx) : null };
      });
      if (!data) return;
      const body = { event: eventName, store_id: tenantId, sent_at: new Date().toISOString(), ...data };
      await Promise.all(hooks.map((hook) => this.post(tenantId, hook, body)));
    } catch (e) {
      this.log.warn(`${eventName} for store ${tenantId}: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** POSTs to one webhook, signed with its secret. The result is saved on the webhook (Settings shows it). */
  private async post(tenantId: string, hook: webhooks, body: { event: string; [field: string]: unknown }) {
    const json = JSON.stringify(body);
    const { secret } = decryptSecrets<{ secret: string }>(hook.signing_secret_encrypted);
    let result: string;
    try {
      // Checked again on every call: the address may point somewhere else by now
      if (!(await isAllowedOutgoingUrl(hook.url))) throw new Error('this address is not allowed (https:// on the public internet only)');
      const response = await fetch(hook.url, {
        method: 'POST',
        redirect: 'manual', // never follow a redirect to another (maybe private) address
        headers: {
          'content-type': 'application/json',
          'user-agent': 'SynexaDesk-Webhooks',
          'x-synexadesk-event': body.event,
          'x-synexadesk-signature': `sha256=${hmac('sha256', secret, json, 'hex')}`,
        },
        body: json,
        signal: AbortSignal.timeout(10_000),
      });
      result = `${response.status} ${response.statusText}`.trim();
    } catch (e) {
      result = `Error: ${e instanceof Error ? e.message : e}`;
    }
    await this.db.forTenant(tenantId, (tx) => tx.webhooks.update({ where: { id: hook.id }, data: { last_result: result, last_sent_at: new Date() } }));
    return result;
  }
}

// ---------- What each event carries ----------

async function ticketData(tx: Tx, ticketId: string) {
  const ticket = await tx.tickets.findUnique({ where: { id: ticketId }, include: TICKET_VIEW });
  if (!ticket) return null;
  return {
    ticket: {
      id: ticket.id,
      number: ticket.number,
      subject: ticket.subject,
      status: ticket.status,
      priority: ticket.priority,
      inbox: ticket.inboxes,
      contact: ticket.contacts,
      assignee: ticket.tenant_members ? { id: ticket.tenant_members.id, name: ticket.tenant_members.users.name } : null,
      team: ticket.teams,
      labels: ticket.ticket_labels.map((l) => l.labels.title),
      created_at: ticket.created_at,
      updated_at: ticket.updated_at,
    },
  };
}

async function messageData(tx: Tx, messageId: string) {
  const message = await tx.messages.findUnique({ where: { id: messageId } });
  if (!message) return null;
  return {
    // kind: incoming = the customer · outgoing = a reply · note = only the team sees it
    message: { id: message.id, kind: message.kind, content: message.content, sender_type: message.sender_type, sender_name: message.sender_name, created_at: message.created_at },
    ...(await ticketData(tx, message.ticket_id)),
  };
}

async function contactData(tx: Tx, contactId: string) {
  const contact = await tx.contacts.findUnique({ where: { id: contactId } });
  if (!contact) return null;
  return { contact: { id: contact.id, name: contact.name, email: contact.email, phone: contact.phone, city: contact.city, created_at: contact.created_at } };
}
