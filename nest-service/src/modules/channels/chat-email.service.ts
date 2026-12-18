import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { chatReplyEmail } from '../mail/templates';
import { RealtimeService } from '../realtime/realtime.service';


/**
 * Settings → Account settings → "Continue chats by email" (like Chatwoot).
 * A website / Shopify chat customer who closed the chat would never see the agent's reply.
 * So when a reply goes out while they are not in the chat, we wait a minute; if they are still away,
 * the replies of that minute are emailed to them (only when we have their email). Their answer goes to the store's support email.
 */
@Injectable()
export class ChatEmailService {
  private readonly log = new Logger('ChatEmail');
  private readonly waiting = new Map<string, NodeJS.Timeout>(); // ticket id → the timer that will send the email
  /** How long to wait before emailing: the customer may come back to the chat, and a few replies go out as one email (tests make it short) */
  waitMs = 60_000;

  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
    private readonly realtime: RealtimeService,
  ) {}

  /** A reply was pushed to a chat customer (identity id = the visitor; since = when that reply was saved) */
  replySent(tenantId: string, ticketId: string, identityId: string, since: Date) {
    if (this.waiting.has(ticketId) || this.isInChat(identityId)) return;
    // The email holds this reply and the ones sent during the wait
    const timer = setTimeout(() => {
      this.waiting.delete(ticketId);
      this.sendIfAway(tenantId, ticketId, identityId, since).catch((e) => this.log.warn(`Ticket ${ticketId}: ${e instanceof Error ? e.message : e}`));
    }, this.waitMs);
    timer.unref?.(); // never keeps the server from stopping
    this.waiting.set(ticketId, timer);
  }

  private isInChat(identityId: string) {
    return this.realtime.onlineVisitors().includes(identityId);
  }

  private async sendIfAway(tenantId: string, ticketId: string, identityId: string, since: Date) {
    if (this.isInChat(identityId)) return; // they came back and saw the replies

    const email = await this.db.forTenant(tenantId, async (tx) => {
      const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, support_email: true, continuity_via_email: true } });
      if (!tenant.continuity_via_email) return null;

      const ticket = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId }, select: { contact_id: true, inboxes: { select: { config: true } } } });
      if (!ticket.contact_id) return null;
      const contact = await tx.contacts.findUnique({ where: { id: ticket.contact_id }, select: { email: true } });
      const saved = await tx.contact_emails.findFirst({ where: { contact_id: ticket.contact_id }, orderBy: [{ is_default: 'desc' }, { created_at: 'asc' }] });
      const to = saved?.email ?? contact?.email;
      if (!to) return null; // the customer never gave an email

      const replies = await tx.messages.findMany({
        where: { ticket_id: ticketId, kind: 'outgoing', created_at: { gte: since } },
        orderBy: { created_at: 'asc' },
        select: { content: true, sender_name: true },
      });
      if (!replies.length) return null;

      const config = ticket.inboxes.config as { domain?: string; shop?: string };
      const site = config.domain ?? config.shop;
      return chatReplyEmail(to, {
        storeName: tenant.name,
        replies: replies.map((r) => ({ from: r.sender_name ?? tenant.name, text: r.content ?? '' })),
        replyTo: tenant.support_email ?? undefined,
        websiteUrl: site ? `https://${site.replace(/^https?:\/\//, '')}` : undefined,
      });
    });
    if (email) await this.mail.send(email);
  }
}
