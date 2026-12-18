import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { isAllowedOutgoingUrl } from '../../common/public-url';
import { decryptSecrets } from '../../common/security';
import { UUID_PATTERN } from '../../common/values';
import { DatabaseService, Tx } from '../../database/database.service';
import { InboundService } from '../channels/inbound.service';
import { LabelsService } from '../labels/labels.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { ContactEmailsService, emailList, maskEmail } from '../contact-emails/contact-emails.service';
import { ShopifyActionsService } from '../shopify/shopify-actions.service';
import { addActivity } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import {
  InternalContactsDto,
  InternalDefaultEmailDto,
  InternalFindOrderDto,
  InternalHandoffDto,
  InternalLabelsDto,
  InternalToolRunDto,
} from './internal-ai.dto';

const LABEL_SLUG_RE = /^[a-z0-9_-]+$/;
const MAX_TOOL_RESULT_CHARS = 1500;
const TOOL_TIMEOUT_MS = 5000;

@Injectable()
export class InternalAiService {
  constructor(
    private readonly db: DatabaseService,
    private readonly shopifyActions: ShopifyActionsService,
    private readonly contactEmails: ContactEmailsService,
    private readonly labels: LabelsService,
    private readonly inbound: InboundService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * The AI tool find_order: the order with this number, looked up live in Shopify.
   * Which email: the one the customer gave now, else their default, else their only one. With several emails and no default
   * the answer is "ask the customer which one". An email the customer gives is saved on the customer (and marked verified when Shopify has an order for it).
   */
  async findOrder(dto: InternalFindOrderDto) {
    const contactId = dto.ticket_id ? await this.db.forTenant(dto.store_id, async (tx) => (await tx.tickets.findUnique({ where: { id: dto.ticket_id }, select: { contact_id: true } }))?.contact_id) : null;

    // Which email
    let email = dto.email?.trim() || '';
    let source = 'message';
    if (contactId) {
      const chosen = await this.contactEmails.choose(dto.store_id, contactId, email);
      if (chosen.source === 'ask') {
        return { found: false, needs_email: true, emails: emailList(chosen.rows), message: 'The customer has several emails. Ask which one the order was placed with (they can answer with the number).' };
      }
      email = chosen.email;
      source = chosen.source;
    }
    if (!email) return { found: false, needs_email: true, emails: [], message: 'Ask the customer for the email the order was placed with.' };

    const result: Record<string, unknown> = { ...(await this.shopifyActions.findOrder(dto.store_id, dto.order_number, email)), email_used: maskEmail(email), email_source: source };
    if (!contactId) return result;

    // An email the customer gave us becomes one of theirs; one with an order in Shopify is verified
    if (source === 'message') await this.contactEmails.add(dto.store_id, contactId, email, result.found === true);
    else if (result.found) await this.contactEmails.add(dto.store_id, contactId, email, true);
    if (!result.found && source !== 'message') result.other_emails = emailList(await this.contactEmails.list(dto.store_id, contactId)).filter((e) => e.email !== maskEmail(email));
    if (result.found && (await this.contactEmails.shouldAskDefault(dto.store_id, contactId))) {
      result.ask_default = true; // the AI service adds the question "which email should be your default?" to its answer
      result.emails = emailList(await this.contactEmails.list(dto.store_id, contactId));
      await this.contactEmails.markAsked(dto.store_id, contactId);
    }
    return result;
  }

  /** The customer answered "which email should be your default?" */
  async setDefaultEmail(dto: InternalDefaultEmailDto) {
    const contactId = await this.db.forTenant(dto.store_id, async (tx) => (await tx.tickets.findUnique({ where: { id: dto.ticket_id }, select: { contact_id: true } }))?.contact_id);
    if (!contactId) throw new NotFoundException('Ticket has no contact');
    const picked = await this.contactEmails.chooseDefault(dto.store_id, contactId, dto.choice);
    if (!picked) return { ok: false, message: 'That is not one of the saved emails.' };
    return { ok: true, email: maskEmail(picked.email) };
  }

  async getContact(dto: InternalContactsDto) {
    const ticket = await this.db.forTenant(dto.store_id, (tx) => this.loadTicket(tx, dto.ticket_id, dto.contact_id));
    const contact = ticket.contacts;
    if (!contact) throw new NotFoundException('Ticket has no contact');
    return {
      id: contact.id,
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
      email_verified: this.isEmailVerified(ticket),
    };
  }

  async addLabel(dto: InternalLabelsDto) {
    const raw = dto.label.trim().toLowerCase();
    const label = await this.resolveLabel(dto.store_id, raw);

    await this.db.forTenant(dto.store_id, async (tx) => {
      await this.loadTicket(tx, dto.ticket_id);
      await tx.ticket_labels.createMany({
        data: [{ tenant_id: dto.store_id, ticket_id: dto.ticket_id, label_id: label.id }],
        skipDuplicates: true,
      });
      await addActivity(tx, dto.store_id, dto.ticket_id, `Captain added the label "${label.title}"`);
    });
    return { ok: true, label_id: label.id, title: label.title };
  }

  async handoff(dto: InternalHandoffDto) {
    const { updated, agent } = await this.db.forTenant(dto.store_id, async (tx) => {
      const ticket = await this.loadTicket(tx, dto.ticket_id);
      const agent = await this.inbound.pickAgent(tx, ticket.inbox_id);
      const updated = await tx.tickets.update({
        where: { id: dto.ticket_id },
        data: { assigned_to_ai: false, assignee_member_id: agent?.id ?? null },
        include: TICKET_VIEW,
      });
      const reasonText = dto.reason ? ` (${dto.reason})` : '';
      const who = agent ? `to ${agent.users.name}` : 'for agent pickup';
      await addActivity(tx, dto.store_id, dto.ticket_id, `Captain handed off this ticket ${who}${reasonText}`);
      return { updated, agent };
    });

    this.realtime.toStore(dto.store_id, 'ticket.updated', updated);
    if (agent) {
      await this.notifications.notify({
        tenantId: dto.store_id,
        recipientMemberId: agent.id,
        type: 'assigned',
        ticket: { id: updated.id, number: updated.number },
        actor: { name: 'Captain' },
        body: `Captain handed off ticket #${updated.number} to you`,
      });
    }
    return { ok: true, ticket_id: updated.id, assignee_member_id: updated.assignee_member_id };
  }

  async runStoreTool(dto: InternalToolRunDto) {
    const { ticket, tool } = await this.db.forTenant(dto.store_id, async (tx) => {
      const ticket = await this.loadTicket(tx, dto.ticket_id, dto.contact_id);
      const tool = await tx.captain_tools.findFirst({
        where: { id: dto.tool_id, assistant_id: ticket.inboxes.assistant_id!, enabled: true },
      });
      if (!tool) throw new NotFoundException('Tool not found or disabled for this assistant');
      return { ticket, tool };
    });

    if (tool.require_email_verification && !this.isEmailVerified(ticket)) {
      throw new ForbiddenException('Email verification is required before running this tool');
    }
    if (!(await isAllowedOutgoingUrl(tool.endpoint_url))) {
      throw new BadRequestException('Tool endpoint URL is not allowed');
    }

    const result = await this.executeToolRequest(tool, dto.arguments ?? {});
    return { ok: true, tool: tool.name, result: result.slice(0, MAX_TOOL_RESULT_CHARS) };
  }

  // ---------- helpers ----------

  private async loadTicket(tx: Tx, ticketId: string, contactId?: string) {
    const ticket = await tx.tickets.findUnique({
      where: { id: ticketId },
      include: { inboxes: true, contacts: true },
    });
    if (!ticket) throw new NotFoundException('Ticket not found in this store');
    if (!ticket.inboxes.assistant_id) throw new ForbiddenException('Assistant is not enabled on this inbox');
    if (contactId && ticket.contact_id !== contactId) {
      throw new ForbiddenException('Contact does not match this ticket');
    }
    return ticket;
  }

  private isEmailVerified(ticket: { contacts: { email: string | null; custom_attributes: unknown } | null; inboxes: { channel_type: string } }) {
    if (!ticket.contacts) return false;
    const attrs = (ticket.contacts.custom_attributes ?? {}) as Record<string, unknown>;
    return Boolean(ticket.contacts.email && (attrs.email_verified === true || ticket.inboxes.channel_type === 'email'));
  }

  private async resolveLabel(storeId: string, raw: string) {
    const store = { tenantId: storeId } as StoreContext;
    const all = await this.labels.list(store);
    if (UUID_PATTERN.test(raw)) {
      const match = all.find((l) => l.id === raw);
      if (!match) throw new NotFoundException('Label not found');
      return match;
    }
    const existing = all.find((l) => l.title.toLowerCase() === raw);
    if (existing) return existing;
    if (!LABEL_SLUG_RE.test(raw)) {
      throw new BadRequestException('Label must use lowercase letters, numbers, - or _');
    }
    return this.labels.create(store, { title: raw });
  }

  private async executeToolRequest(
    tool: {
      method: string;
      endpoint_url: string;
      auth_type: string;
      auth_config_encrypted: Uint8Array | null;
      headers: unknown;
    },
    args: Record<string, unknown>,
  ): Promise<string> {
    const headers = this.buildToolHeaders(tool);
    let url = tool.endpoint_url;
    let body: string | undefined;

    if (tool.method === 'GET') {
      const target = new URL(url);
      for (const [k, v] of Object.entries(args)) target.searchParams.set(k, String(v ?? ''));
      url = target.toString();
    } else {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(args);
    }

    try {
      const response = await fetch(url, { method: tool.method, headers, body, signal: AbortSignal.timeout(TOOL_TIMEOUT_MS) });
      const text = await response.text();
      if (!response.ok) throw new BadGatewayException(`Tool endpoint returned ${response.status}`);
      return text;
    } catch (err) {
      if (err instanceof BadGatewayException) throw err;
      throw new BadGatewayException('Tool endpoint request failed');
    }
  }

  private buildToolHeaders(tool: {
    auth_type: string;
    auth_config_encrypted: Uint8Array | null;
    headers: unknown;
  }): Record<string, string> {
    const headers: Record<string, string> = {};
    const customHeaders = Array.isArray(tool.headers) ? tool.headers : [];
    for (const h of customHeaders as Array<{ name?: string; value?: string }>) {
      if (h?.name && h?.value) headers[h.name] = String(h.value);
    }

    const auth = decryptSecrets<Record<string, string>>(tool.auth_config_encrypted);
    if (tool.auth_type === 'bearer' && auth.token) headers.authorization = `Bearer ${auth.token}`;
    if (tool.auth_type === 'api_key' && auth.key) headers[auth.header || 'x-api-key'] = auth.key;
    if (tool.auth_type === 'basic' && auth.username) {
      headers.authorization = `Basic ${Buffer.from(`${auth.username}:${auth.password ?? ''}`).toString('base64')}`;
    }
    return headers;
  }
}
