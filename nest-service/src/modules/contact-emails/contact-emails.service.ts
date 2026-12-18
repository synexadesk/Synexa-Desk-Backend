import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { contact_emails } from '@prisma/client';
import { TicketEvent, TicketEventName, TicketEvents } from '../../common/ticket-events';
import { DatabaseService, Tx } from '../../database/database.service';

/** A customer keeps at most this many emails (each one is a Shopify search when the orders are shown) */
export const MAX_EMAILS = 5;

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** The emails written in a text (lower case, each once) */
export const findEmails = (text: string): string[] => [...new Set((text.match(EMAIL_PATTERN) ?? []).map((e) => e.toLowerCase()))];

/** "sara.khan@gmail.com" → "s***@gmail.com" (shown to a customer, never the whole address) */
export const maskEmail = (email: string) => `${email[0]}***${email.slice(email.indexOf('@'))}`;

/** What the AI (and the panel) is told about the customer's emails: a number, the masked email, and whether it is the default */
export const emailList = (rows: contact_emails[]) => rows.map((r, i) => ({ n: i + 1, email: maskEmail(r.email), default: r.default_chosen && r.is_default }));

/** Which email to look up orders with */
export type EmailChoice =
  | { email: string; source: 'message' | 'default' | 'only' }
  | { email: null; source: 'ask'; rows: contact_emails[] }; // several emails and no default chosen yet: ask the customer

/**
 * The emails of a customer. The email they write from is the first one; every email they tell us in a chat is added.
 * Orders are looked up per email. When there are several, one can be the default (the customer chooses it, see `chooseDefault`).
 */
@Injectable()
export class ContactEmailsService implements OnModuleInit {
  private readonly log = new Logger('ContactEmails');

  constructor(
    private readonly db: DatabaseService,
    private readonly events: TicketEvents,
  ) {}

  onModuleInit() {
    this.events.listen((name, event) => this.onTicketEvent(name, event));
  }

  /** The customer wrote: every email in their message becomes one of their emails (on any channel, AI or not) */
  private async onTicketEvent(name: TicketEventName, event: TicketEvent) {
    if (name !== 'message_created' || !event.message?.content) return;
    const emails = findEmails(event.message.content);
    if (!emails.length) return;
    try {
      const contactId = await this.db.forTenant(event.tenantId, async (tx) => (await tx.tickets.findUnique({ where: { id: event.ticketId }, select: { contact_id: true } }))?.contact_id);
      if (!contactId) return;
      for (const email of emails) await this.add(event.tenantId, contactId, email);
    } catch (e) {
      this.log.warn(`Emails of ticket ${event.ticketId}: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** All emails of the customer, oldest first (the number 1, 2, 3 the customer is shown) */
  list(tenantId: string, contactId: string) {
    return this.db.forTenant(tenantId, (tx) => this.rows(tx, tenantId, contactId));
  }

  /** Adds an email (once). `verified`: Shopify has an order for it. Returns null when the customer already has the most emails. */
  async add(tenantId: string, contactId: string, raw: string, verified = false) {
    const email = raw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    return this.db.forTenant(tenantId, async (tx) => {
      const rows = await this.rows(tx, tenantId, contactId);
      const known = rows.find((r) => r.email === email);
      if (known) return verified && !known.verified ? tx.contact_emails.update({ where: { id: known.id }, data: { verified: true } }) : known;
      if (rows.length >= MAX_EMAILS) return null;

      // skipDuplicates: two messages at the same moment must not fail on the same email
      await tx.contact_emails.createMany({ data: [{ tenant_id: tenantId, contact_id: contactId, email, verified, is_default: !rows.some((r) => r.is_default) }], skipDuplicates: true });
      const created = await tx.contact_emails.findFirstOrThrow({ where: { contact_id: contactId, email } });
      // The customer's main email, when they had none (not when another customer already has it)
      const contact = await tx.contacts.findUnique({ where: { id: contactId }, select: { email: true } });
      if (contact && !contact.email && !(await tx.contacts.findFirst({ where: { email }, select: { id: true } }))) {
        await tx.contacts.update({ where: { id: contactId }, data: { email } });
      }
      return created;
    });
  }

  /** The customer's own choice (1, 2 … or an email): this one is used when they give no email */
  async chooseDefault(tenantId: string, contactId: string, choice: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      const rows = await this.rows(tx, tenantId, contactId);
      const picked = this.pick(rows, choice);
      if (!picked) return null;
      await tx.contact_emails.updateMany({ where: { contact_id: contactId }, data: { is_default: false, default_chosen: false } });
      return tx.contact_emails.update({ where: { id: picked.id }, data: { is_default: true, default_chosen: true } });
    });
  }

  /** Which email to look up orders with: the one in the message, else the default, else the only one, else ask */
  async choose(tenantId: string, contactId: string, fromMessage?: string): Promise<EmailChoice> {
    const rows = await this.list(tenantId, contactId);
    if (fromMessage?.trim()) {
      const picked = this.pick(rows, fromMessage); // "2" means the second saved email
      return { email: picked?.email ?? fromMessage.trim().toLowerCase(), source: 'message' };
    }
    const chosen = rows.find((r) => r.is_default && r.default_chosen);
    if (chosen) return { email: chosen.email, source: 'default' };
    if (rows.length === 1) return { email: rows[0].email, source: 'only' };
    return { email: null, source: 'ask', rows };
  }

  /** Several emails, none chosen as default yet, and we have not asked about the newest: time to ask which is the default */
  async shouldAskDefault(tenantId: string, contactId: string) {
    const rows = await this.list(tenantId, contactId);
    return rows.length >= 2 && !rows.some((r) => r.default_chosen) && rows.some((r) => !r.asked_at) ? rows : null;
  }

  markAsked(tenantId: string, contactId: string) {
    return this.db.forTenant(tenantId, (tx) => tx.contact_emails.updateMany({ where: { contact_id: contactId, asked_at: null }, data: { asked_at: new Date() } }));
  }

  // ---------------------------------------------------------------- helpers

  /** "2" → the second email; an address → that email; anything else → none */
  private pick(rows: contact_emails[], choice: string) {
    const text = choice.trim().toLowerCase();
    if (/^\d$/.test(text)) return rows[Number(text) - 1];
    return rows.find((r) => r.email === text);
  }

  /** The emails of the customer; the one they write from is added first if it is missing */
  private async rows(tx: Tx, tenantId: string, contactId: string) {
    let rows = await tx.contact_emails.findMany({ where: { contact_id: contactId }, orderBy: { created_at: 'asc' } });
    const main = (await tx.contacts.findUnique({ where: { id: contactId }, select: { email: true } }))?.email?.toLowerCase();
    if (main && !rows.some((r) => r.email === main)) {
      await tx.contact_emails.createMany({ data: [{ tenant_id: tenantId, contact_id: contactId, email: main, is_default: !rows.some((r) => r.is_default), created_at: new Date(0) }], skipDuplicates: true }); // the first one
      rows = await tx.contact_emails.findMany({ where: { contact_id: contactId }, orderBy: { created_at: 'asc' } });
    }
    return rows;
  }
}
