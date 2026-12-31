import { Injectable, Logger } from '@nestjs/common';
import { contacts, inbox_business_hours, inboxes, tickets } from '@prisma/client';
import { TicketEvents } from '../../common/ticket-events';
import { DatabaseService, Tx } from '../../database/database.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { companyIdForEmail } from '../contacts/contact-helpers';
import { addActivity, addSystemReply, nextTicketNumber, removeTicketLabel } from '../tickets/ticket-helpers';
import { isOpenAt } from '../../common/business-hours';
import { FileStorage } from '../../common/file-storage';
import { decryptSecrets } from '../../common/security';
import { env } from '../../config/env';
import { downloadIncomingFile, IncomingFile } from './incoming-files';
import { TiktokService } from './tiktok.service';
import { adapters, WIDGET_CHANNELS } from './adapters';
import { OutboundService } from './outbound.service';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { IncomingMessage, StatusUpdate, ReadUntil } from './channel.types';

/** An inbox and its store, found from a channel key */
export interface InboxRef {
  inboxId: string;
  tenantId: string;
}

// A status may only move forward: sending → sent → delivered → read
const STATUS_ORDER = ['sending', 'sent', 'delivered', 'read'];

// Messenger and Instagram webhooks only carry an id, so a new customer first gets a name like "Messenger user 1967"
const PLACEHOLDER_NAME = /^(Messenger|Instagram) user \d+$/;

/**
 * Everything that comes IN from customers ends here, whatever the channel:
 * webhooks (WhatsApp, Instagram, Messenger, Telegram, SMS), emails and the website widget.
 */
@Injectable()
export class InboundService {
  private readonly log = new Logger('Inbound');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly sla: SlaClockService,
    private readonly events: TicketEvents,
    private readonly outbound: OutboundService,
    private readonly storage: FileStorage,
    private readonly tiktok: TiktokService,
  ) {}

  /** "Which inbox and which store is this?" (find_inbox_by_key() in migration 004) */
  async findInbox(channelTypes: string[], key: string | undefined): Promise<InboxRef | null> {
    if (!key) return null;
    const [row] = await this.db.$queryRaw<{ inbox_id: string; tenant_id: string }[]>`
      SELECT * FROM find_inbox_by_key(${channelTypes}::text[], ${key})`;
    return row ? { inboxId: row.inbox_id, tenantId: row.tenant_id } : null;
  }

  /**
   * One customer message → customer + ticket + message.
   * Safe to run twice for the same message: the second time nothing is saved (duplicate = true).
   */
  async receive(ref: InboxRef, raw: IncomingMessage) {
    const incoming = await this.withProfile(ref, raw);
    const saved = await this.db.forTenant(ref.tenantId, async (tx) => {
      const inbox = await tx.inboxes.findUniqueOrThrow({ where: { id: ref.inboxId }, include: { inbox_business_hours: true } });

      // 1. Did we already save this message? (providers send again when unsure)
      if (incoming.externalId) {
        const seen = await tx.messages.findFirst({
          where: { external_id: incoming.externalId, tickets: { inbox_id: inbox.id } },
          select: { id: true },
        });
        if (seen) return null;
      }

      // 2. The customer, 3. their ticket, 4. the message
      const { contact, isNewContact } = await this.findOrCreateCustomer(tx, inbox, incoming);
      // A blocked customer (Contacts → Block): their messages are not saved — no ticket, no notification
      if (contact.blocked) return 'blocked' as const;
      const { ticket, isNew, reopened } = await this.findOrCreateTicket(tx, inbox, contact, incoming);
      const message = await tx.messages.create({
        data: {
          tenant_id: inbox.tenant_id,
          ticket_id: ticket.id,
          kind: 'incoming',
          sender_type: 'contact',
          sender_contact_id: contact.id,
          sender_name: contact.name,
          content: incoming.text,
          external_id: incoming.externalId,
          content_attributes: {
            ...(incoming.subject ? { subject: incoming.subject } : {}),
            // What the customer sent (the bytes themselves are kept as files, see keepFiles)
            ...(incoming.attachments?.length ? { attachments: incoming.attachments.map((a) => ({ type: a.type, name: a.name, url: a.url })) } : {}),
          },
        },
      });
      await tx.contacts.update({ where: { id: contact.id }, data: { last_activity_at: new Date() } });
      if (!isNew) await this.sla.onCustomerMessage(tx, ticket.id); // SLA: the next reply is due
      // The database trigger also updated the ticket's waiting_since / last_activity_at
      const fresh = await tx.tickets.findUniqueOrThrow({ where: { id: ticket.id }, include: TICKET_VIEW });
      const inboxAgents = isNew ? await this.agentsOfInbox(tx, inbox.id) : [];
      return { message, ticket: fresh, isNew, reopened, inboxAgents, inbox, newContactId: isNewContact ? contact.id : null };
    });

    if (!saved) return { duplicate: true as const, blocked: false };
    if (saved === 'blocked') return { duplicate: true as const, blocked: true }; // nothing was saved, like a repeat

    // Live: agents see the new message (and the ticket list moves)
    this.realtime.messageCreated(ref.tenantId, saved.message);
    this.realtime.toStore(ref.tenantId, saved.isNew ? 'ticket.created' : 'ticket.updated', saved.ticket);

    // 🔔 A new ticket: everyone who works on this inbox (each one's settings decide app / email / nothing)
    const { ticket, message } = saved;
    if (saved.isNew) {
      await this.notifications.notifyMany({
        tenantId: ref.tenantId,
        recipientMemberIds: saved.inboxAgents.filter((id) => id !== ticket.assignee_member_id), // they get "assigned" below
        type: 'ticket_created',
        ticket: { id: ticket.id, number: ticket.number },
        actor: { name: message.sender_name },
        body: `New ticket #${ticket.number}: "${message.content.slice(0, 120)}"`,
      });
    }

    // 🔔 for the ticket's agent: a new ticket was given to them, or their customer wrote again
    if (ticket.assignee_member_id) {
      await this.notifications.notify({
        tenantId: ref.tenantId,
        recipientMemberId: ticket.assignee_member_id,
        type: saved.isNew ? 'assigned' : 'new_message',
        ticket: { id: ticket.id, number: ticket.number },
        actor: { name: saved.isNew ? 'Synexa Desk' : message.sender_name },
        body: saved.isNew ? `Auto-assigned new ticket #${ticket.number} to you` : `Wrote: "${message.content.slice(0, 120)}"`,
      });
    }

    // A new conversation: the greeting, or the away message outside business hours
    if (saved.isNew) await this.sendAutoReply(ref, saved.inbox, ticket.id);

    // The customer's files: OmniDesk keeps its own copy. Not awaited: the provider gets its answer first (downloads can be slow).
    if (incoming.attachments?.length) void this.keepFiles(ref, saved.inbox, message.id, ticket.id, incoming.attachments);

    // Automations: a new ticket / a reopened ticket / the customer wrote
    const event = { tenantId: ref.tenantId, ticketId: ticket.id };
    if (saved.isNew) await this.events.emit('ticket_created', event);
    if (saved.reopened) await this.events.emit('ticket_opened', event);
    await this.events.emit('message_created', { ...event, message: { id: message.id, content: message.content } });
    if (saved.newContactId) await this.events.contactCreated(ref.tenantId, saved.newContactId);

    return { duplicate: false as const, message: saved.message, ticket: saved.ticket };
  }

  /** "Delivered" / "read" / "failed" for a message WE sent */
  async applyStatus(ref: InboxRef, update: StatusUpdate) {
    const message = await this.db.forTenant(ref.tenantId, async (tx) => {
      const found = await tx.messages.findFirst({
        where: { external_id: update.externalId, kind: 'outgoing', tickets: { inbox_id: ref.inboxId } },
      });
      if (!found) return null;

      const now = found.delivery_status ?? 'sending';
      const forward =
        update.status === 'failed'
          ? now === 'sending' || now === 'sent' // a delivered message can't fail any more
          : STATUS_ORDER.indexOf(update.status) > STATUS_ORDER.indexOf(now);
      if (!forward) return null; // e.g. "delivered" arriving after "read"

      const attributes = { ...(found.content_attributes as object), ...(update.error ? { error: update.error } : {}) };
      return tx.messages.update({ where: { id: found.id }, data: { delivery_status: update.status, content_attributes: attributes } });
    });
    if (message) this.realtime.toTicket(message.ticket_id, 'message.updated', message);
    return message;
  }

  /**
   * "The customer read everything up to <until>" (TikTok tells it this way, for the whole chat):
   * our replies in that chat sent before then become "read".
   */
  async markReadUntil(ref: InboxRef, read: ReadUntil) {
    const updated = await this.db.forTenant(ref.tenantId, async (tx) => {
      const where = {
        kind: 'outgoing',
        delivery_status: { in: ['sent', 'delivered'] },
        created_at: { lte: read.until },
        tickets: { inbox_id: ref.inboxId, contacts: { contact_identities: { some: { inbox_id: ref.inboxId, source_id: read.sourceId } } } },
      };
      const messages = await tx.messages.findMany({ where, select: { id: true } });
      await tx.messages.updateMany({ where: { id: { in: messages.map((m) => m.id) } }, data: { delivery_status: 'read' } });
      return tx.messages.findMany({ where: { id: { in: messages.map((m) => m.id) } } });
    });
    for (const message of updated) this.realtime.toTicket(message.ticket_id, 'message.updated', message);
    return updated.length;
  }

  // ---------- helpers ----------

  /** Downloads and saves each file the customer sent (one that fails is logged; the message stays) */
  private async keepFiles(ref: InboxRef, inbox: inboxes, messageId: string, ticketId: string, files: IncomingFile[]) {
    const secrets = decryptSecrets<Record<string, string>>(inbox.secrets_encrypted);
    for (const file of files) {
      try {
        const bytes =
          inbox.channel_type === 'tiktok' && file.url?.startsWith('tiktok-media:')
            ? await this.tiktok.downloadMedia(ref.tenantId, inbox, file.url) // needs a fresh TikTok token
            : await downloadIncomingFile(file, inbox.channel_type, secrets);
        if (!bytes) continue;
        const name = file.name || `${file.type.split('/')[0] || 'file'}`;
        const storageKey = await this.storage.save(ref.tenantId, name, bytes);
        await this.db.forTenant(ref.tenantId, (tx) =>
          tx.message_attachments.create({
            data: { tenant_id: ref.tenantId, message_id: messageId, file_name: name, content_type: mimeType(file.type), size_bytes: bytes.length, storage_key: storageKey },
          }),
        );
      } catch (e) {
        this.log.warn(`A file of message ${messageId} was not kept: ${e instanceof Error ? e.message : e}`);
      }
    }
    this.realtime.toTicket(ticketId, 'message.updated', { id: messageId, ticket_id: ticketId }); // agents load the files
  }

  /**
   * Settings → Inboxes: outside business hours → the away message; otherwise → the greeting (if turned on).
   * The website widget shows these itself, so it is skipped here. These don't count as a reply (migration 011).
   */
  private async sendAutoReply(ref: InboxRef, inbox: inboxes & { inbox_business_hours: inbox_business_hours[] }, ticketId: string) {
    if (WIDGET_CHANNELS.includes(inbox.channel_type)) return;
    const away = inbox.business_hours_enabled && !isOpenAt(inbox) ? inbox.out_of_office_message?.trim() : null;
    const text = away || (inbox.greeting_enabled ? inbox.greeting_message?.trim() : null);
    if (!text) return;

    const message = await this.db.forTenant(ref.tenantId, (tx) => addSystemReply(tx, ref.tenantId, ticketId, text, { type: away ? 'away_message' : 'greeting' }));
    this.realtime.messageCreated(ref.tenantId, message);
    await this.outbound.deliver(ref.tenantId, message.id);
  }

  /**
   * Messenger / Instagram: ask Meta for the customer's real name and picture.
   * Done before the database transaction (it is a network call), and only when needed:
   * a new customer, a placeholder name, or a customer we never looked up. Any failure just keeps the old behaviour.
   */
  private async withProfile(ref: InboxRef, incoming: IncomingMessage): Promise<IncomingMessage> {
    try {
      const known = await this.db.forTenant(ref.tenantId, async (tx) => {
        const inbox = await tx.inboxes.findUnique({ where: { id: ref.inboxId } });
        if (!inbox) return null;
        const identity = await tx.contact_identities.findUnique({
          where: { inbox_id_source_id: { inbox_id: inbox.id, source_id: incoming.sourceId } },
          include: { contacts: true },
        });
        return { inbox, contact: identity?.contacts ?? null };
      });
      const adapter = known ? adapters[known.inbox.channel_type] : undefined;
      if (!known || !adapter?.lookupProfile || !known.inbox.channel_key) return incoming;

      // No picture yet: ask again, but not on every message (at most once in 10 minutes)
      const attributes = (known.contact?.custom_attributes ?? {}) as { avatar_url?: string; profile_checked_at?: string };
      const lastCheck = attributes.profile_checked_at ? Date.parse(attributes.profile_checked_at) : 0;
      const needsPicture = !attributes.avatar_url && Date.now() - lastCheck > 10 * 60_000;
      const needsLookup = !known.contact || PLACEHOLDER_NAME.test(known.contact.name) || needsPicture;
      if (!needsLookup) return incoming;

      const profile = await adapter.lookupProfile(
        {
          inboxId: known.inbox.id,
          inboxName: known.inbox.name,
          channelKey: known.inbox.channel_key,
          config: (known.inbox.config ?? {}) as Record<string, unknown>,
          secrets: decryptSecrets(known.inbox.secrets_encrypted),
        },
        incoming.sourceId,
      );
      return { ...incoming, name: profile?.name ?? incoming.name, avatarUrl: profile?.avatarUrl, profileChecked: true };
    } catch (error) {
      this.log.warn(`Could not look up the customer's profile: ${error instanceof Error ? error.message : error}`);
      return incoming;
    }
  }

  // The same person writing again is found by their id in this inbox.
  // A new person is matched to an existing contact by email or phone (one person, many channels).
  private async findOrCreateCustomer(tx: Tx, inbox: inboxes, m: IncomingMessage): Promise<{ contact: contacts; isNewContact: boolean }> {
    const identity = await tx.contact_identities.findUnique({
      where: { inbox_id_source_id: { inbox_id: inbox.id, source_id: m.sourceId } },
      include: { contacts: true },
    });
    if (identity) {
      // A customer we only knew by a placeholder name (or never looked up): fill in what the provider told us
      const attributes = (identity.contacts.custom_attributes ?? {}) as Record<string, unknown>;
      const betterName = m.name && PLACEHOLDER_NAME.test(identity.contacts.name) && m.name !== identity.contacts.name ? m.name : null;
      if (betterName || m.profileChecked) {
        const updated = await tx.contacts.update({
          where: { id: identity.contacts.id },
          data: {
            ...(betterName ? { name: betterName } : {}),
            custom_attributes: { ...attributes, ...(m.avatarUrl ? { avatar_url: m.avatarUrl } : {}), profile_checked_at: new Date().toISOString() },
          },
        });
        return { contact: updated, isNewContact: false };
      }
      return { contact: identity.contacts, isNewContact: false };
    }

    const existing = m.email
      ? await tx.contacts.findFirst({ where: { email: m.email } })
      : m.phone
        ? await tx.contacts.findFirst({ where: { phone: m.phone } })
        : null;
    const contact =
      existing ??
      (await tx.contacts.create({
        data: {
          tenant_id: inbox.tenant_id,
          name: m.name || m.email || m.phone || m.sourceId,
          email: m.email,
          phone: m.phone,
          company_id: await companyIdForEmail(tx, m.email), // a work email joins its company
          ...(m.avatarUrl || m.profileChecked
            ? { custom_attributes: { ...(m.avatarUrl ? { avatar_url: m.avatarUrl } : {}), ...(m.profileChecked ? { profile_checked_at: new Date().toISOString() } : {}) } }
            : {}),
        },
      }));
    await tx.contact_identities.create({
      data: { tenant_id: inbox.tenant_id, contact_id: contact.id, inbox_id: inbox.id, source_id: m.sourceId },
    });
    return { contact, isNewContact: !existing };
  }

  // Email: the ticket of the email this one replies to.  Other channels: the customer's latest ticket here.
  // Open → add to it.  Solved → reopen it.  Closed (or none) → a new ticket.
  private async findOrCreateTicket(tx: Tx, inbox: inboxes, contact: contacts, m: IncomingMessage) {
    let last: tickets | null = null;
    if (inbox.channel_type === 'email') {
      if (m.threadIds?.length) {
        const earlier = await tx.messages.findFirst({
          where: { external_id: { in: m.threadIds }, tickets: { inbox_id: inbox.id } },
          orderBy: { created_at: 'desc' },
          select: { tickets: true },
        });
        last = earlier?.tickets ?? null;
      }
    } else if (!m.newTicket) {
      const mine = { inbox_id: inbox.id, contact_id: contact.id }; // a visitor can only pick one of their own tickets
      const chosen = m.ticketId ? await tx.tickets.findFirst({ where: { id: m.ticketId, ...mine } }) : null;
      last = chosen ?? (await tx.tickets.findFirst({ where: mine, orderBy: { created_at: 'desc' } }));
    }

    if (last && last.status !== 'closed') {
      const reopened = last.status === 'solved';
      if (reopened) {
        await tx.tickets.update({ where: { id: last.id }, data: { status: 'open', solved_at: null } });
        await addActivity(tx, inbox.tenant_id, last.id, 'Reopened: the customer wrote again');
        await removeTicketLabel(tx, last.id, 'resolved');
      }
      return { ticket: last, isNew: false, reopened };
    }

    const captainReady = Boolean(env.aiServiceUrl && env.serviceToken && inbox.assistant_id && !contact.blocked);
    const assignee = !captainReady && inbox.auto_assign && !contact.blocked ? await this.pickAgent(tx, inbox.id) : null;
    const ticket = await tx.tickets.create({
      data: {
        tenant_id: inbox.tenant_id,
        number: await nextTicketNumber(tx, inbox.tenant_id),
        inbox_id: inbox.id,
        contact_id: contact.id,
        subject: (m.subject ?? m.text).slice(0, 120),
        external_id: inbox.channel_type === 'email' ? m.externalId : undefined,
        follow_up_of_id: last?.id, // the closed ticket this one continues
        assignee_member_id: assignee?.id,
        assigned_to_ai: captainReady,
      },
    });
    if (last) await addActivity(tx, inbox.tenant_id, ticket.id, `Follow-up of ticket #${last.number}`);
    if (assignee) await addActivity(tx, inbox.tenant_id, ticket.id, `Auto-assigned to ${assignee.users.name}`);
    return { ticket, isNew: true, reopened: false };
  }

  // The agents chosen for this inbox, or everyone in the store when none were chosen
  private async agentsOfInbox(tx: Tx, inboxId: string) {
    const chosen = await tx.inbox_members.findMany({ where: { inbox_id: inboxId }, select: { member_id: true } });
    if (chosen.length) return chosen.map((m) => m.member_id);
    const everyone = await tx.tenant_members.findMany({ where: { invitation_accepted_at: { not: null } }, select: { id: true } });
    return everyone.map((m) => m.id);
  }

  /**
   * Auto-assign: who gets a new ticket. Only online agents who accept new tickets, of this inbox
   * (or of the whole store when the inbox has no agents chosen). The inbox's assignment policy decides:
   *   balanced     the agent with the fewest open tickets (also when there is no policy)
   *   round_robin  the agent who got a ticket the longest time ago (they take turns)
   *   agent_capacity  agents with that many open tickets are skipped
   */
  async pickAgent(tx: Tx, inboxId: string) {
    const link = await tx.assignment_policy_inboxes.findUnique({ where: { inbox_id: inboxId }, include: { assignment_policies: true } });
    const policy = link?.assignment_policies.enabled ? link.assignment_policies : null;

    const inboxAgents = await tx.inbox_members.findMany({ where: { inbox_id: inboxId }, select: { member_id: true } });
    const candidates = await tx.tenant_members.findMany({
      where: {
        availability: 'online',
        accepts_new_tickets: true,
        invitation_accepted_at: { not: null },
        ...(inboxAgents.length ? { id: { in: inboxAgents.map((a) => a.member_id) } } : {}),
      },
      select: {
        id: true,
        users: { select: { name: true } },
        _count: { select: { tickets: { where: { status: { in: ['new', 'open', 'pending'] } } } } },
      },
    });
    const agents = policy ? candidates.filter((a) => a._count.tickets < policy.agent_capacity) : candidates;

    if (policy?.method === 'round_robin') {
      // When did each agent last get a ticket? Never = first in line.
      const last = await tx.tickets.groupBy({ by: ['assignee_member_id'], where: { assignee_member_id: { in: agents.map((a) => a.id) } }, _max: { created_at: true } });
      const lastTime = (id: string) => last.find((l) => l.assignee_member_id === id)?._max.created_at?.getTime() ?? 0;
      agents.sort((a, b) => lastTime(a.id) - lastTime(b.id));
    } else {
      agents.sort((a, b) => a._count.tickets - b._count.tickets);
    }
    return agents[0] ?? null;
  }
}

// WhatsApp / Meta say "image", "document"…; email and SMS give a real type like "application/pdf"
function mimeType(type: string) {
  if (type.includes('/')) return type;
  const known: Record<string, string> = { image: 'image/jpeg', sticker: 'image/webp', video: 'video/mp4', audio: 'audio/ogg', voice: 'audio/ogg' };
  return known[type] ?? 'application/octet-stream';
}
