import { Global, Injectable, Logger, Module } from '@nestjs/common';

// "Something happened to a ticket" (or a new contact was added).
// Tickets, messages, contacts and channels announce it; automations (Settings → Automation) and
// webhooks (Settings → Integrations) listen. This keeps those modules apart.
//   message_created = the customer wrote      reply_created = an agent replied or wrote a note
// Automations only run rules saved for an event, so the newer events don't start any rule.

export type TicketEventName = 'ticket_created' | 'ticket_updated' | 'ticket_opened' | 'ticket_solved' | 'message_created' | 'reply_created';

export interface TicketEvent {
  tenantId: string;
  ticketId: string;
  message?: { id: string; content: string }; // message_created / reply_created
}

type Listener = (name: TicketEventName, event: TicketEvent) => Promise<unknown>;
type ContactListener = (event: { tenantId: string; contactId: string }) => Promise<unknown>;

@Injectable()
export class TicketEvents {
  private readonly log = new Logger('TicketEvents');
  private readonly listeners: Listener[] = [];
  private readonly contactListeners: ContactListener[] = [];

  listen(listener: Listener) {
    this.listeners.push(listener);
  }

  /** "A new contact was added" (by hand, by import, or a new customer writing in) */
  listenToContacts(listener: ContactListener) {
    this.contactListeners.push(listener);
  }

  async contactCreated(tenantId: string, contactId: string) {
    for (const listener of this.contactListeners) {
      await listener({ tenantId, contactId }).catch((e) => this.log.warn(`contact_created ${contactId}: ${e instanceof Error ? e.message : e}`));
    }
  }

  /** Runs every listener and waits for them. A failing listener is logged; it never breaks the request. */
  async emit(name: TicketEventName, event: TicketEvent) {
    for (const listener of this.listeners) {
      await listener(name, event).catch((e) => this.log.warn(`${name} on ticket ${event.ticketId}: ${e instanceof Error ? e.message : e}`));
    }
  }
}

@Global()
@Module({ providers: [TicketEvents], exports: [TicketEvents] })
export class TicketEventsModule {}
