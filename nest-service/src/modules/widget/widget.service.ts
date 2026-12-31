import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { isOpenAt } from '../../common/business-hours';
import { tooMany } from '../../common/rate-limit';
import { PlatformConfig } from '../../common/platform-config';
import { randomToken, sha256 } from '../../common/security';
import { DatabaseService } from '../../database/database.service';
import { WIDGET_CHANNELS } from '../channels/adapters';
import { InboundService } from '../channels/inbound.service';
import { toVisitorMessage } from '../channels/outbound.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CaptainService } from '../captain/captain.service';
import { StartSessionDto, WidgetAskDto } from './widget.dto';

// What a website visitor may upload (the file's type as the browser reports it)
const VISITOR_FILE_TYPES =
  /^(image\/(png|jpe?g|gif|webp|heic|heif|avif|bmp)|video\/(mp4|quicktime|webm|3gpp|x-matroska)|audio\/(mpeg|mp4|ogg|wav|webm|aac|x-m4a)|application\/(pdf|msword|vnd\.openxmlformats-officedocument\.[\w.+-]+|vnd\.ms-excel|vnd\.ms-powerpoint)|text\/(plain|csv))$/;

// A visitor is saved as  contact_identities.source_id = "visitor:" + sha256(visitor token),
// so the token itself is never stored (like a password).
const visitorSourceId = (visitorToken: string) => `visitor:${sha256(visitorToken)}`;

/**
 * The website / Shopify chat widget. No login: the widget knows its inbox by the public token,
 * and the customer by the visitor token their browser keeps.
 */
@Injectable()
export class WidgetService {
  constructor(
    private readonly db: DatabaseService,
    private readonly inbound: InboundService,
    private readonly realtime: RealtimeService,
    private readonly platform: PlatformConfig,
    private readonly captain: CaptainService,
  ) {}

  /** The widget's look and texts */
  async config(token: string, origin?: string) {
    const { inbox } = await this.inboxFor(token, origin);
    return {
      name: inbox.name,
      widget: inbox.widget_settings, // color, position, title, tagline…
      greeting: inbox.greeting_enabled ? inbox.greeting_message : null,
      prechat: inbox.prechat_enabled ? { message: inbox.prechat_message, fields: inbox.prechat_fields } : null,
      online: isOpenAt(inbox),
      away_message: inbox.out_of_office_message,
      csat: inbox.csat_enabled,
    };
  }

  /** The pre-chat form: makes the customer and gives the browser its visitor token */
  async startSession(dto: StartSessionDto, origin?: string) {
    const { ref, inbox } = await this.inboxFor(dto.token, origin);

    // Required pre-chat fields (name / email / phone)
    if (inbox.prechat_enabled) {
      const fields = (inbox.prechat_fields as { key: string; label?: string; enabled?: boolean; required?: boolean }[]) ?? [];
      const missing = fields.filter((f) => f.enabled !== false && f.required && ['name', 'email', 'phone'].includes(f.key) && !dto[f.key as 'name']);
      if (missing.length) throw new BadRequestException(`Please fill in: ${missing.map((f) => f.label ?? f.key).join(', ')}`);
    }

    const visitorToken = randomToken();
    const email = dto.email?.trim().toLowerCase() || undefined;
    await this.db.forTenant(ref.tenantId, async (tx) => {
      // A visitor is known by their browser's token, never by the email they type (anyone can type any email).
      // So a returning customer in a new browser is a new contact. The email is still saved in their email list,
      // so their orders can be found; it becomes the main email only when no other customer has it yet.
      const emailTaken = email ? !!(await tx.contacts.findFirst({ where: { email }, select: { id: true } })) : false;
      const contact = await tx.contacts.create({
        data: { tenant_id: ref.tenantId, name: dto.name?.trim() || `Website visitor ${visitorToken.slice(0, 4)}`, email: emailTaken ? undefined : email, phone: dto.phone },
      });
      if (email) await tx.contact_emails.create({ data: { tenant_id: ref.tenantId, contact_id: contact.id, email, is_default: true } });
      await tx.contact_identities.create({
        data: { tenant_id: ref.tenantId, contact_id: contact.id, inbox_id: ref.inboxId, source_id: visitorSourceId(visitorToken) },
      });
    });
    return { visitor_token: visitorToken };
  }

  /**
   * A website's "ask us" box: the inbox's assistant answers one question, and NOTHING is saved
   * (no contact, ticket, message or run: it is the Playground, opened to the public by the widget token).
   * The page keeps the chat; a refresh forgets it. Only answers that are safe to show are returned;
   * for everything else the page shows its own "book a demo" text (`handoff`), because nobody is notified.
   */
  async ask(dto: WidgetAskDto, ip: string, origin?: string) {
    if (tooMany(`widget-ask:${ip}`, 60, 60) || tooMany(`widget-ask:${dto.token}`, 300, 60)) throw new HttpException('Too many questions, please wait a minute', HttpStatus.TOO_MANY_REQUESTS);
    const { ref, inbox } = await this.inboxFor(dto.token, origin);
    if (!inbox.assistant_id) throw new BadRequestException('This chat has no assistant yet');

    const result = await this.captain.playground(ref.tenantId, { assistant_id: inbox.assistant_id, message: dto.message, history: dto.history });
    const text = result.text?.trim() ?? '';
    // "drafted" is a reply that a person would normally read first. It is shown only when it passed every check
    // (it was drafted because the assistant had little to go on, for example an unrelated question), never when a check failed.
    const safe = result.outcome === 'replied' || result.outcome === 'resolved' || (result.outcome === 'drafted' && (!result.guard || result.guard.output === 'ok'));
    if (safe && text) return { reply: text, handoff: false };
    // A person asked for, or a very upset customer: the page points to "Book a demo" / email. A blocked message (an attack on the prompt) gets nothing special.
    const inputOk = !result.guard?.input || result.guard.input === 'ok';
    return { reply: null, handoff: result.outcome === 'handed_off' && inputOk };
  }

  /** The customer writes → it becomes a ticket like any other channel */
  async sendMessage(token: string, visitorToken: string | undefined, content: string, origin?: string, chat: { ticketId?: string; newChat?: boolean } = {}) {
    const { ref, identity } = await this.visitor(token, visitorToken, origin);
    if (tooMany(`widget:${identity.id}`, 20, 60)) throw new HttpException('Too many messages, please wait a minute', HttpStatus.TOO_MANY_REQUESTS);

    const result = await this.inbound.receive(ref, { sourceId: identity.source_id, text: content, ticketId: chat.ticketId, newTicket: chat.newChat });
    if (result.duplicate && result.blocked) throw new ForbiddenException('You cannot send messages in this chat');
    if (result.duplicate) throw new BadRequestException('Message not saved');
    this.realtime.rememberVisitor(result.ticket.id, identity.id); // replies can now be pushed to this visitor at once
    return toVisitorMessage(result.message);
  }

  /** The customer sends a picture, video, PDF or document. It becomes a message with a file, like on any other channel. */
  async sendFile(
    token: string,
    visitorToken: string | undefined,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
    caption: string | undefined,
    origin?: string,
    chat: { ticketId?: string; newChat?: boolean } = {},
  ) {
    const { ref, identity } = await this.visitor(token, visitorToken, origin);
    if (tooMany(`widget-file:${identity.id}`, 10, 60)) throw new HttpException('Too many files, please wait a minute', HttpStatus.TOO_MANY_REQUESTS);

    // The visitor is a stranger: only common picture / video / audio / document types (never html, svg, scripts…)
    if (!VISITOR_FILE_TYPES.test(file.mimetype)) throw new BadRequestException('This kind of file is not allowed. Send a picture, video, PDF or document.');
    const maxMb = await this.platform.maxUploadMb();
    if (file.size > maxMb * 1024 * 1024) throw new BadRequestException(`Files can be up to ${maxMb} MB`);

    const result = await this.inbound.receive(ref, {
      sourceId: identity.source_id,
      text: caption?.trim() || `📎 ${file.originalname}`,
      ticketId: chat.ticketId,
      newTicket: chat.newChat,
      attachments: [{ type: file.mimetype, name: file.originalname, content: file.buffer }],
    });
    if (result.duplicate && result.blocked) throw new ForbiddenException('You cannot send messages in this chat');
    if (result.duplicate) throw new BadRequestException('Message not saved');
    this.realtime.rememberVisitor(result.ticket.id, identity.id);
    return toVisitorMessage(result.message); // the file itself is saved a moment later: it shows from the history
  }

  /** The chat history (only customer messages and replies — never private notes) */
  async messages(token: string, visitorToken: string | undefined, after?: string, origin?: string) {
    const { ref, identity } = await this.visitor(token, visitorToken, origin);
    return this.db.forTenant(ref.tenantId, async (tx) => {
      const since = after ? (await tx.messages.findUnique({ where: { id: after }, select: { created_at: true } }))?.created_at : undefined;
      const rows = await tx.messages.findMany({
        where: {
          kind: { in: ['incoming', 'outgoing'] },
          tickets: { inbox_id: ref.inboxId, contact_id: identity.contact_id },
          ...(since ? { created_at: { gt: since } } : {}),
        },
        include: { message_attachments: true, tickets: { select: { status: true } } },
        orderBy: { created_at: 'asc' },
        take: 200,
      });
      // ticket_status lets the widget show open / pending / closed next to each chat
      return rows.map((m) => ({ ...toVisitorMessage(m, m.message_attachments), ticket_status: m.tickets.status }));
    });
  }

  /** The visitor behind a visitor token (used by the REST routes and the socket) */
  async visitor(token: string, visitorToken: string | undefined, origin?: string) {
    if (!visitorToken) throw new UnauthorizedException('Start a chat first (POST /widget/sessions)');
    const { ref } = await this.inboxFor(token, origin);
    const identity = await this.db.forTenant(ref.tenantId, (tx) =>
      tx.contact_identities.findUnique({ where: { inbox_id_source_id: { inbox_id: ref.inboxId, source_id: visitorSourceId(visitorToken) } } }),
    );
    if (!identity) throw new UnauthorizedException('Unknown visitor, please start a new chat');
    return { ref, identity };
  }

  // The inbox for a widget token. If the inbox lists allowed_domains, only those websites may use it.
  private async inboxFor(token: string, origin?: string) {
    const ref = await this.inbound.findInbox(WIDGET_CHANNELS, token);
    if (!ref) throw new NotFoundException('Unknown widget token');
    const inbox = await this.db.forTenant(ref.tenantId, (tx) =>
      tx.inboxes.findUniqueOrThrow({ where: { id: ref.inboxId }, include: { inbox_business_hours: true } }),
    );

    const allowed = (inbox.config as { allowed_domains?: string[] })?.allowed_domains ?? [];
    if (origin && allowed.length) {
      const host = new URL(origin).hostname;
      if (!allowed.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
        throw new ForbiddenException('This website may not use this chat widget');
      }
    }
    return { ref, inbox };
  }
}
