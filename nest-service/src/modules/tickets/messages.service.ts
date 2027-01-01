import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService, Tx } from '../../database/database.service';
import { addActivity, addTicketLabel } from './ticket-helpers';
import { TICKET_VIEW } from './tickets.service';
import { randomUUID } from 'node:crypto';
import { OutboundService, toVisitorMessage } from '../channels/outbound.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { mustSeeTicket } from './ticket-scope';
import { RealtimeService } from '../realtime/realtime.service';
import { SendTemplateDto } from '../templates/templates.dto';
import { SendDraftDto, SendMessageDto, UploadedFileData } from './tickets.dto';
import { FileStorage, fileLink } from '../../common/file-storage';
import { PlatformConfig } from '../../common/platform-config';
import { TicketEvents } from '../../common/ticket-events';

// The conversation inside a ticket: customer messages, agent replies, private notes and AI drafts
@Injectable()
export class MessagesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly outbound: OutboundService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly sla: SlaClockService,
    private readonly storage: FileStorage,
    private readonly config: PlatformConfig,
    private readonly events: TicketEvents,
  ) {}

  // Oldest first. An AI draft comes with its review info in `draft` (else draft = null).
  list(store: StoreContext, ticketId: string) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, ticketId); // custom roles may only see some tickets
      const messages = await tx.messages.findMany({
        where: { ticket_id: ticketId },
        include: { message_attachments: true },
        orderBy: { created_at: 'asc' },
      });
      const drafts = await tx.ai_drafts.findMany({ where: { ticket_id: ticketId } });
      return messages.map((m) => ({
        ...m,
        // Each file: what it is + a signed link the browser can open (the size as a number: the column is a bigint)
        message_attachments: m.message_attachments.map((a) => ({ id: a.id, file_name: a.file_name, content_type: a.content_type, size_bytes: Number(a.size_bytes), url: fileLink(a.storage_key) })),
        draft: drafts.find((d) => d.message_id === m.id) ?? null,
      }));
    });
  }

  // An agent replies to the customer (outgoing) or writes a private note for the team (note), maybe with a file.
  // A reply is saved as "sending" and then sent right away to the customer's channel (WhatsApp, email, widget…).
  async send(store: StoreContext, ticketId: string, dto: SendMessageDto, file?: UploadedFileData) {
    const savedFile = file ? await this.saveFile(store, file) : null;
    const messageId = randomUUID(); // known before saving, so the website visitor can get the reply at once
    const { message, ticket, mentioned } = await this.db.forTenant(store.tenantId, async (tx) => {
      const ticket = await mustSeeTicket(tx, store, ticketId);

      // Allowed to see the ticket: a website visitor gets the reply NOW, while the rest is still being saved
      if (dto.kind === 'outgoing' && !savedFile) {
        this.pushToVisitorNow(ticketId, { id: messageId, content: dto.content, sender_name: store.name, sender_type: 'member' });
      }

      const message = await tx.messages.create({
        data: {
          id: messageId,
          tenant_id: store.tenantId,
          ticket_id: ticketId,
          kind: dto.kind,
          sender_type: 'member',
          sender_member_id: store.memberId,
          sender_name: store.name,
          content: dto.content,
          delivery_status: dto.kind === 'outgoing' ? 'sending' : null,
        },
      });
      if (savedFile) await tx.message_attachments.create({ data: { ...savedFile, tenant_id: store.tenantId, message_id: message.id } });

      // The agent now takes part in this ticket ("Participating" view)
      await tx.ticket_participants.upsert({
        where: { ticket_id_member_id: { ticket_id: ticketId, member_id: store.memberId } },
        create: { tenant_id: store.tenantId, ticket_id: ticketId, member_id: store.memberId },
        update: {},
      });

      // The first reply moves a new ticket to open, and stops the SLA reply clocks
      if (dto.kind === 'outgoing' && ticket.status === 'new') {
        await tx.tickets.update({ where: { id: ticketId }, data: { status: 'open' } });
      }
      if (dto.kind === 'outgoing') await this.sla.onAgentReply(tx, ticketId);

      // "@Ali" in a private note: remember who was mentioned
      const mentioned = dto.kind === 'note' ? await this.findMentions(tx, dto.content) : [];
      if (mentioned.length) {
        await tx.message_mentions.createMany({
          data: mentioned.map((member_id) => ({ tenant_id: store.tenantId, message_id: message.id, member_id })),
          skipDuplicates: true,
        });
      }
      return { message, ticket, mentioned };
    });

    this.realtime.messageCreated(store.tenantId, message);
    for (const memberId of mentioned) {
      await this.notifications.notify({
        tenantId: store.tenantId,
        recipientMemberId: memberId,
        type: 'mention',
        ticket: { id: ticket.id, number: ticket.number },
        actor: { memberId: store.memberId, name: store.name },
        body: `Mentioned you: "${dto.content.slice(0, 120)}"`,
      });
    }
    await this.events.emit('reply_created', { tenantId: store.tenantId, ticketId, message: { id: message.id, content: message.content } }); // webhooks
    if (dto.kind !== 'outgoing') return message; // notes stay inside OmniDesk
    return this.outbound.deliver(store.tenantId, message.id); // → "sent" or "failed" (+ the reason)
  }

  // Send a failed reply again (e.g. after the inbox was reconnected)
  // A file the agent attached: checked (size), then saved (common/file-storage.ts)
  private async saveFile(store: StoreContext, file: UploadedFileData) {
    const maxMb = await this.config.maxUploadMb(); // Super Admin → Settings → MAXIMUM_FILE_UPLOAD_SIZE
    if (file.size > maxMb * 1024 * 1024) throw new BadRequestException(`Files can be up to ${maxMb} MB`);
    const storageKey = await this.storage.save(store.tenantId, file.originalname, file.buffer);
    return { file_name: file.originalname, content_type: file.mimetype || 'application/octet-stream', size_bytes: file.size, storage_key: storageKey };
  }

  /**
   * WhatsApp: send an approved template (Settings → Templates), e.g. "Hi {{1}}, your order {{2}} has shipped".
   * Templates are the only messages WhatsApp allows 24 hours after the customer's last message.
   */
  async sendTemplate(store: StoreContext, ticketId: string, dto: SendTemplateDto) {
    const message = await this.db.forTenant(store.tenantId, async (tx) => {
      const ticket = await mustSeeTicket(tx, store, ticketId);
      const template = await tx.message_templates.findUniqueOrThrow({ where: { id: dto.template_id } });
      if (template.inbox_id !== ticket.inbox_id) throw new BadRequestException('This template belongs to another inbox');
      if (template.status !== 'approved') throw new BadRequestException('Only templates approved by WhatsApp can be sent');

      const params = dto.params ?? [];
      const needed = new Set(template.body.match(/\{\{\d+\}\}/g) ?? []).size;
      if (params.length !== needed || params.some((p) => !p.trim())) throw new BadRequestException(`This template needs ${needed} value(s) for {{1}}, {{2}}…`);

      const message = await tx.messages.create({
        data: {
          tenant_id: store.tenantId,
          ticket_id: ticketId,
          kind: 'outgoing',
          sender_type: 'member',
          sender_member_id: store.memberId,
          sender_name: store.name,
          content: template.body.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1]), // what the team sees
          delivery_status: 'sending',
          content_attributes: { template: { name: template.name, language: template.language, params } },
        },
      });
      await this.sla.onAgentReply(tx, ticketId);
      return message;
    });
    this.realtime.messageCreated(store.tenantId, message);
    await this.events.emit('reply_created', { tenantId: store.tenantId, ticketId, message: { id: message.id, content: message.content } }); // webhooks
    return this.outbound.deliver(store.tenantId, message.id);
  }

  async retry(store: StoreContext, ticketId: string, messageId: string) {
    const message = await this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, ticketId);
      return tx.messages.findFirst({ where: { id: messageId, ticket_id: ticketId } });
    });
    if (!message) throw new NotFoundException('Message not found');
    if (message.kind !== 'outgoing' || message.delivery_status !== 'failed') {
      throw new ConflictException('Only a failed reply can be sent again');
    }
    await this.db.forTenant(store.tenantId, (tx) => tx.messages.update({ where: { id: messageId }, data: { delivery_status: 'sending' } }));
    return this.outbound.deliver(store.tenantId, messageId);
  }

  // AI review mode: an agent approves Captain's draft (maybe after editing it) and it goes to the customer
  async sendDraft(store: StoreContext, ticketId: string, messageId: string, dto: SendDraftDto) {
    const sentId = randomUUID(); // known before saving, so the website visitor can get it at once
    let handedOver = false;
    const sent = await this.db.forTenant(store.tenantId, async (tx) => {
      const { draft, message } = await this.findWaitingDraft(tx, store, ticketId, messageId);
      const content = dto.content ?? message.content;
      this.pushToVisitorNow(ticketId, { id: sentId, content, sender_name: message.sender_name, sender_type: 'assistant' });

      const sent = await tx.messages.create({
        data: {
          id: sentId,
          tenant_id: store.tenantId,
          ticket_id: ticketId,
          kind: 'outgoing',
          sender_type: 'assistant',
          sender_assistant_id: draft.assistant_id,
          sender_name: message.sender_name,
          content,
          delivery_status: 'sending',
          content_attributes: { reviewed_by: store.name, edited: dto.content !== undefined && dto.content !== message.content },
        },
      });

      await tx.ai_drafts.update({
        where: { message_id: messageId },
        data: { status: 'sent', decided_by_member_id: store.memberId, decided_at: new Date(), sent_message_id: sent.id },
      });
      await this.sla.onAgentReply(tx, ticketId); // an approved draft is a reply too
      await this.clearReviewLabel(tx, ticketId);
      await addTicketLabel(tx, store.tenantId, ticketId, 'ai-reply'); // the AI's answer went out (after the review)

      // The AI said the team still has a job here (check a payment, decide on a replacement...): the person who sent
      // the draft takes the chat, and the AI stops answering it
      const needsTeam = (message.content_attributes as { needs_team?: string[] } | null)?.needs_team ?? [];
      if (needsTeam.length) {
        const ticket = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId }, select: { assignee_member_id: true } });
        await tx.tickets.update({
          where: { id: ticketId },
          data: { assigned_to_ai: false, ...(ticket.assignee_member_id ? {} : { assignee_member_id: store.memberId }) },
        });
        await addActivity(tx, store.tenantId, ticketId, `The AI handed this chat to ${store.name} after the reply, to finish it`);
        handedOver = true;
      }
      return sent;
    });

    if (handedOver) {
      const ticket = await this.db.forTenant(store.tenantId, (tx) => tx.tickets.findUnique({ where: { id: ticketId }, include: TICKET_VIEW }));
      this.realtime.toStore(store.tenantId, 'ticket.updated', ticket);
    }
    this.realtime.messageCreated(store.tenantId, sent);
    return this.outbound.deliver(store.tenantId, sent.id); // to the customer's channel (before, an approved draft was only saved)
  }

  // Website visitors only: tells their browser about a reply straight away. Other channels are sent by outbound.deliver().
  private pushToVisitorNow(ticketId: string, m: { id: string; content: string; sender_name: string | null; sender_type: string }) {
    this.realtime.toVisitorOfTicket(
      ticketId,
      'message.created',
      toVisitorMessage({ id: m.id, ticket_id: ticketId, kind: 'outgoing', content: m.content, sender_name: m.sender_name ?? '', sender_type: m.sender_type, created_at: new Date() }),
    );
  }

  // AI review mode: an agent throws Captain's draft away (nothing goes to the customer)
  discardDraft(store: StoreContext, ticketId: string, messageId: string) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await this.findWaitingDraft(tx, store, ticketId, messageId);
      const draft = await tx.ai_drafts.update({
        where: { message_id: messageId },
        data: { status: 'discarded', decided_by_member_id: store.memberId, decided_at: new Date() },
      });
      await this.clearReviewLabel(tx, ticketId);
      return draft;
    });
  }

  // ---------- helpers ----------

  // "@Ali" or "@Ali Hassan" (any case) → that agent. First name or full name.
  private async findMentions(tx: Tx, text: string) {
    if (!text.includes('@')) return [];
    const agents = await tx.tenant_members.findMany({ select: { id: true, users: { select: { name: true } } } });
    const note = text.toLowerCase();
    const isMentioned = (name: string) => new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(note);
    return agents
      .filter((a) => {
        const full = a.users.name.toLowerCase();
        return isMentioned(full) || isMentioned(full.split(' ')[0]);
      })
      .map((a) => a.id);
  }

  // The draft must exist, still wait for review, and you must be allowed to review it:
  // the chosen reviewer, anyone (if the assistant allows it) or an administrator.
  private async findWaitingDraft(tx: Tx, store: StoreContext, ticketId: string, messageId: string) {
    await mustSeeTicket(tx, store, ticketId);
    const draft = await tx.ai_drafts.findFirst({ where: { message_id: messageId, ticket_id: ticketId } });
    if (!draft) throw new NotFoundException('Draft not found');
    if (draft.status !== 'waiting') throw new ConflictException(`This draft was already ${draft.status}`);

    const allowed = store.role === 'administrator' || draft.review_by_anyone || draft.reviewer_member_id === store.memberId;
    if (!allowed) throw new ForbiddenException('Only the chosen reviewer can decide on this draft');

    const message = await tx.messages.findUniqueOrThrow({ where: { id: messageId } });
    return { draft, message };
  }

  // The "ai-review" label is taken off once no draft on the ticket is waiting
  private async clearReviewLabel(tx: Tx, ticketId: string) {
    const waiting = await tx.ai_drafts.count({ where: { ticket_id: ticketId, status: 'waiting' } });
    if (waiting === 0) await tx.ticket_labels.deleteMany({ where: { ticket_id: ticketId, labels: { title: 'ai-review' } } });
  }
}
