import { Injectable, Logger } from '@nestjs/common';
import { FileStorage } from '../../common/file-storage';
import { DatabaseService, Tx } from '../../database/database.service';
import { MailService } from '../mail/mail.service';

/** The customer part of Shopify's privacy webhooks */
interface ShopifyCustomer {
  id?: number | string;
  email?: string | null;
  phone?: string | null;
}

/**
 * Shopify's privacy webhooks (every app must handle them):
 *   customers/data_request → email the store's administrators everything we hold about that customer
 *   customers/redact       → delete everything we hold about that customer
 *   shop/redact            → (48 hours after the app was removed) delete the chats of that Shopify shop
 * All three work inside one store (tenant), so another store's data is never touched.
 */
@Injectable()
export class ShopifyPrivacyService {
  private readonly log = new Logger('ShopifyPrivacy');

  constructor(
    private readonly db: DatabaseService,
    private readonly storage: FileStorage,
    private readonly mail: MailService,
  ) {}

  /** Everything we hold about the customer → one email with a JSON file to every administrator */
  async exportCustomer(tenantId: string, customer: ShopifyCustomer, shop: string) {
    const { data, admins } = await this.db.forTenant(tenantId, async (tx) => {
      const contactIds = await this.contactIds(tx, customer);
      const contacts = await tx.contacts.findMany({
        where: { id: { in: contactIds } },
        include: { contact_emails: true, contact_notes: true },
      });
      const tickets = await tx.tickets.findMany({
        where: { contact_id: { in: contactIds } },
        include: { messages: { where: { kind: { in: ['incoming', 'outgoing'] } }, orderBy: { created_at: 'asc' }, include: { message_attachments: true } } },
      });
      const admins = await tx.tenant_members.findMany({ where: { role: 'administrator', invitation_accepted_at: { not: null } }, select: { users: { select: { email: true } } } });

      const data = {
        shop,
        requested_for: { email: customer.email ?? null, phone: customer.phone ?? null },
        contacts: contacts.map((c) => ({
          name: c.name, email: c.email, phone: c.phone, city: c.city, country: c.country, created_at: c.created_at,
          other_emails: c.contact_emails.map((e) => e.email),
          notes: c.contact_notes.map((n) => ({ body: n.body, created_at: n.created_at })),
        })),
        tickets: tickets.map((t) => ({
          number: t.number, subject: t.subject, status: t.status, created_at: t.created_at,
          messages: t.messages.map((m) => ({ from: m.sender_name, kind: m.kind, text: m.content, at: m.created_at, files: m.message_attachments.map((a) => a.file_name) })),
        })),
      };
      return { data, admins: admins.map((a) => a.users.email) };
    });

    const text = [
      `Shopify sent a data request for a customer of ${shop}.`,
      'The data Synexa Desk holds about this customer is attached as a JSON file.',
      'Please send it to the customer as Shopify asks (within 30 days).',
    ].join('\n');
    for (const to of admins) {
      await this.mail.send({
        to,
        subject: `Customer data request for ${shop}`,
        text,
        html: text.split('\n').map((line) => `<p>${line}</p>`).join(''),
        attachments: [{ filename: 'customer-data.json', content: JSON.stringify(data, null, 2) }],
      });
    }
    if (!admins.length) this.log.warn(`Data request for ${shop}: the store has no administrator to send it to`);
  }

  /** Deletes the customer's contacts, chats, messages and files */
  async eraseCustomer(tenantId: string, customer: ShopifyCustomer) {
    const keys = await this.db.forTenant(tenantId, async (tx) => {
      const contactIds = await this.contactIds(tx, customer);
      if (!contactIds.length) return [];
      const ticketIds = (await tx.tickets.findMany({ where: { contact_id: { in: contactIds } }, select: { id: true } })).map((t) => t.id);
      return this.deleteChats(tx, ticketIds, contactIds);
    });
    await this.removeFiles(keys);
  }

  /** The Shopify shop is gone for good: delete its chats, and the customers who have nothing left elsewhere */
  async eraseShop(tenantId: string, inboxId: string) {
    const keys = await this.db.forTenant(tenantId, async (tx) => {
      const tickets = await tx.tickets.findMany({ where: { inbox_id: inboxId }, select: { id: true, contact_id: true } });
      const identities = await tx.contact_identities.findMany({ where: { inbox_id: inboxId }, select: { contact_id: true } });
      const ticketIds = tickets.map((t) => t.id);
      const files = await this.deleteChats(tx, ticketIds, []);

      // A customer goes only when no chat and no other inbox is left for them
      const candidates = [...new Set([...tickets.map((t) => t.contact_id), ...identities.map((i) => i.contact_id)])].filter((id): id is string => !!id);
      const leaving = [];
      for (const id of candidates) {
        const chats = await tx.tickets.count({ where: { contact_id: id } });
        const elsewhere = await tx.contact_identities.count({ where: { contact_id: id, inbox_id: { not: inboxId } } });
        if (!chats && !elsewhere) leaving.push(id);
      }
      await tx.contacts.deleteMany({ where: { id: { in: leaving } } });
      return files;
    });
    await this.removeFiles(keys);
  }

  // The contacts of this store that match the customer's email, phone or Shopify id
  private async contactIds(tx: Tx, customer: ShopifyCustomer) {
    const email = customer.email?.trim().toLowerCase();
    const phone = customer.phone?.trim();
    const or: object[] = [];
    if (email) or.push({ email }, { contact_emails: { some: { email: { equals: email, mode: 'insensitive' } } } });
    if (phone) or.push({ phone });
    if (customer.id) or.push({ shopify_customer_id: BigInt(customer.id) });
    if (!or.length) return [];
    return (await tx.contacts.findMany({ where: { OR: or }, select: { id: true } })).map((c) => c.id);
  }

  // Deletes the tickets (their messages go with them) and the contacts → the keys of the files to remove
  private async deleteChats(tx: Tx, ticketIds: string[], contactIds: string[]) {
    const files = await tx.message_attachments.findMany({ where: { messages: { ticket_id: { in: ticketIds } } }, select: { storage_key: true } });
    await tx.tickets.deleteMany({ where: { id: { in: ticketIds } } });
    await tx.contacts.deleteMany({ where: { id: { in: contactIds } } });
    return files.map((f) => f.storage_key);
  }

  // Files are removed after the database work is saved; one that fails is logged, the rest still go
  private async removeFiles(keys: string[]) {
    for (const key of keys) {
      await this.storage.remove(key).catch((e) => this.log.error(`File ${key} was not deleted: ${e.message}`));
    }
  }
}
