import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { TicketEvents } from '../../common/ticket-events';
import { pageArgs, pageResult } from '../../common/pagination';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService, Tx } from '../../database/database.service';
import { CsatService } from '../csat/csat.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { RealtimeService } from '../realtime/realtime.service';
import { addActivity, addTicketLabel, autoAssignInTeam, nextTicketNumber, removeTicketLabel, statusDates } from './ticket-helpers';
import { countStates, replyStates } from './ticket-reply-state';
import { mustSeeTicket, ticketScope } from './ticket-scope';
import { CreateTicketDto, SetTicketLabelsDto, TicketListQuery, UpdateTicketDto } from './tickets.dto';

// What the ticket list and the ticket page show next to the ticket itself
export const TICKET_VIEW = {
  contacts: { select: { id: true, name: true, email: true, phone: true, custom_attributes: true } },
  inboxes: { select: { id: true, name: true, channel_type: true } },
  teams: { select: { id: true, name: true } },
  tenant_members: { select: { id: true, users: { select: { name: true, avatar_url: true } } } }, // the assignee
  ticket_labels: { select: { labels: { select: { id: true, title: true, color: true } } } },
  sla_policies: { select: { id: true, name: true } },
} as const;

// Tickets: list + filters, create, assign, change status, labels
@Injectable()
export class TicketsService {
  private readonly log = new Logger('Tickets');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly sla: SlaClockService,
    private readonly csat: CsatService,
    private readonly events: TicketEvents,
  ) {}

  list(store: StoreContext, q: TicketListQuery) {
    const where: Prisma.ticketsWhereInput = {};
    if (q.view === 'mine') where.assignee_member_id = store.memberId;
    if (q.view === 'unassigned') where.assignee_member_id = null;
    if (q.status?.length) where.status = { in: q.status };
    if (q.inbox_id) where.inbox_id = q.inbox_id;
    if (q.team_id) where.team_id = q.team_id;
    if (q.label) where.ticket_labels = { some: { labels: { title: q.label } } };
    if (q.search) {
      where.OR = [
        { subject: { contains: q.search, mode: 'insensitive' } },
        { contacts: { name: { contains: q.search, mode: 'insensitive' } } },
      ];
      // "#1042" or "1042" also finds the ticket by its number
      if (/^#?\d{1,9}$/.test(q.search)) where.OR.push({ number: Number(q.search.replace('#', '')) });
    }

    // Custom roles may only see some tickets (ticket-scope.ts)
    const scope = ticketScope(store);
    if (scope) where.AND = [scope];

    return this.db.forTenant(store.tenantId, async (tx) => {
      // Words inside the messages too (full-text search, see messages.search in the schema)
      if (q.search && where.OR) where.OR.push({ id: { in: await this.ticketsWithWords(tx, q.search) } });
      const total = await tx.tickets.count({ where });
      const found = await tx.tickets.findMany({ where, include: TICKET_VIEW, orderBy: { last_activity_at: 'desc' }, ...pageArgs(q) });
      const states = await replyStates(tx, found.map((t) => t.id));
      const rows = found.map((t) => ({ ...t, reply_state: states.get(t.id) ?? null }));
      return pageResult(rows, total, q);
    });
  }

  /**
   * The three counters above the list (Conversation colours): needs a reply (red), awaiting (amber), solved today (teal).
   * Only tickets this person may see; spam and non-support-related tickets are not counted.
   */
  counters(store: StoreContext) {
    const scope = ticketScope(store);
    return this.db.forTenant(store.tenantId, async (tx) => {
      const { timezone } = await tx.tenants.findUniqueOrThrow({ where: { id: store.tenantId }, select: { timezone: true } });
      const [{ start }] = await tx.$queryRaw<{ start: Date }[]>`SELECT date_trunc('day', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone} AS start`;
      const tickets = await tx.tickets.findMany({
        where: { AND: [scope ?? {}, { OR: [{ status: { notIn: ['solved', 'closed'] } }, { solved_at: { gte: start } }, { closed_at: { gte: start } }] }] },
        select: { id: true },
      });
      return countStates((await replyStates(tx, tickets.map((t) => t.id))).values());
    });
  }

  get(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, id);
      const ticket = await tx.tickets.findUniqueOrThrow({ where: { id }, include: TICKET_VIEW });
      return { ...ticket, reply_state: (await replyStates(tx, [id])).get(id) ?? null };
    });
  }

  async create(store: StoreContext, { sla_policy_id, ...dto }: CreateTicketDto) {
    const ticket = await this.db.forTenant(store.tenantId, async (tx) => {
      await this.checkLinks(tx, { ...dto, sla_policy_id });
      const created = await tx.tickets.create({ data: { ...dto, tenant_id: store.tenantId, number: await nextTicketNumber(tx, store.tenantId) } });
      await addActivity(tx, store.tenantId, created.id, `${store.name} created this ticket`);
      if (sla_policy_id) await this.sla.apply(tx, created.id, sla_policy_id);
      const picked = await autoAssignInTeam(tx, created.id); // the team gives it to one of its agents (Settings → Teams)
      if (picked) await addActivity(tx, store.tenantId, created.id, `The team gave this ticket to ${picked}`);
      return tx.tickets.findUniqueOrThrow({ where: { id: created.id }, include: TICKET_VIEW });
    });
    // Live updates go out only after the database saved everything
    this.realtime.toStore(store.tenantId, 'ticket.created', ticket);
    await this.notifyAssignee(store, ticket);
    await this.events.emit('ticket_created', { tenantId: store.tenantId, ticketId: ticket.id }); // automations
    return ticket;
  }

  async update(store: StoreContext, id: string, { sla_policy_id, ...dto }: UpdateTicketDto) {
    const { ticket, assigneeChanged, solvedNow, openedNow } = await this.db.forTenant(store.tenantId, async (tx) => {
      const before = await mustSeeTicket(tx, store, id);
      await this.checkLinks(tx, { ...dto, sla_policy_id });
      const data: Prisma.ticketsUncheckedUpdateInput = { ...dto };

      // Keep the custom values that were not sent
      const attributes = { ...(before.custom_attributes as Prisma.JsonObject), ...dto.custom_attributes };
      if (dto.custom_attributes) data.custom_attributes = attributes;

      // Dates used by Reports
      if (dto.status && dto.status !== before.status) {
        if (dto.status === 'solved') await this.checkRequiredAttributes(tx, attributes);
        Object.assign(data, statusDates(dto.status));
      }

      // A ticket is owned by a person OR by Captain, never both
      if (dto.assignee_member_id) data.assigned_to_ai = false;
      else if (dto.assigned_to_ai) {
        data.assignee_member_id = null;
        data.custom_attributes = withoutMuted((data.custom_attributes as Prisma.JsonObject) ?? (before.custom_attributes as Prisma.JsonObject));
      }

      let ticket = await tx.tickets.update({ where: { id }, data, include: TICKET_VIEW });

      const solvedNow = ticket.status !== before.status && ['solved', 'closed'].includes(ticket.status);
      if (ticket.status !== before.status) {
        await addActivity(tx, store.tenantId, id, `${store.name} changed the status to ${ticket.status.replace('_', ' ')}`);
      }
      if (solvedNow) await this.sla.onSolved(tx, id);
      // The "resolved" label follows the status
      if (solvedNow && ticket.status === 'solved') await addTicketLabel(tx, store.tenantId, id, 'resolved');
      if (['solved', 'closed'].includes(before.status) && !['solved', 'closed'].includes(ticket.status)) await removeTicketLabel(tx, id, 'resolved');

      // A new SLA policy (or none): the clocks are worked out again
      if (sla_policy_id !== undefined && sla_policy_id !== before.sla_policy_id) {
        await this.sla.apply(tx, id, sla_policy_id);
        const policy = sla_policy_id ? await tx.sla_policies.findUniqueOrThrow({ where: { id: sla_policy_id } }) : null;
        await addActivity(tx, store.tenantId, id, policy ? `${store.name} added the SLA policy "${policy.name}"` : `${store.name} removed the SLA policy`);
      }
      // Moved to a team without an agent: the team gives it to one of its agents (Settings → Teams → Allow auto assignment)
      const teamPicked = dto.team_id && dto.team_id !== before.team_id && dto.assignee_member_id === undefined ? await autoAssignInTeam(tx, id) : null;
      if (teamPicked) await addActivity(tx, store.tenantId, id, `The team gave this ticket to ${teamPicked}`);

      if (solvedNow || sla_policy_id !== undefined || teamPicked) ticket = await tx.tickets.findUniqueOrThrow({ where: { id }, include: TICKET_VIEW });
      const assigneeChanged = ticket.assignee_member_id !== before.assignee_member_id;
      if (assigneeChanged && !teamPicked) {
        const assignee = ticket.tenant_members?.users.name;
        await addActivity(tx, store.tenantId, id, assignee ? `${store.name} assigned this ticket to ${assignee}` : `${store.name} removed the assignee`);
      }
      const openedNow = ticket.status === 'open' && before.status !== 'open';
      return { ticket, assigneeChanged, solvedNow: solvedNow && ticket.status === 'solved', openedNow };
    });
    this.realtime.toStore(store.tenantId, 'ticket.updated', ticket);
    if (assigneeChanged) await this.notifyAssignee(store, ticket);
    // "How did we do?" to the customer (if the inbox has CSAT on). A failed send never undoes "solved".
    if (solvedNow) await this.csat.sendSurvey(store.tenantId, id).catch((e) => this.log.warn(`CSAT for ${id}: ${e}`));

    // Automations (their own changes don't come back here)
    await this.events.emit('ticket_updated', { tenantId: store.tenantId, ticketId: id });
    if (openedNow) await this.events.emit('ticket_opened', { tenantId: store.tenantId, ticketId: id });
    if (solvedNow) await this.events.emit('ticket_solved', { tenantId: store.tenantId, ticketId: id });
    return ticket;
  }

  /**
   * The AI on / off button of ONE chat. Off: Captain stays quiet here and the team handles it.
   * On: Captain answers again (a ticket belongs to a person OR to Captain, so the assignee is cleared).
   */
  async setAi(store: StoreContext, id: string, enabled: boolean) {
    const ticket = await this.db.forTenant(store.tenantId, async (tx) => {
      const before = await mustSeeTicket(tx, store, id);
      if (enabled) {
        const inbox = await tx.inboxes.findUniqueOrThrow({ where: { id: before.inbox_id }, select: { assistant_id: true } });
        if (!inbox.assistant_id) throw new BadRequestException('No Captain assistant is connected to this inbox');
      }
      if (before.assigned_to_ai === enabled) return tx.tickets.findUniqueOrThrow({ where: { id }, include: TICKET_VIEW }); // nothing to change

      const saved = await tx.tickets.update({
        where: { id },
        data: enabled ? { assigned_to_ai: true, assignee_member_id: null, custom_attributes: withoutMuted(before.custom_attributes as Prisma.JsonObject) } : { assigned_to_ai: false },
        include: TICKET_VIEW,
      });
      await addActivity(tx, store.tenantId, id, `${store.name} turned the AI ${enabled ? 'on' : 'off'} for this chat`);
      return saved;
    });
    this.realtime.toStore(store.tenantId, 'ticket.updated', ticket);
    return ticket;
  }

  /** The "Send CSAT" button: the satisfaction survey goes to the customer now, through the ticket's own channel */
  async sendCsat(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => mustSeeTicket(tx, store, id));
    const sent = await this.csat.sendSurvey(store.tenantId, id, true);
    if (!sent) throw new ConflictException('The survey was already sent, or this ticket has no customer to send it to');
    return { ok: true };
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.tickets.delete({ where: { id } }));
    return { ok: true };
  }

  // Replace the ticket's labels with the given list
  setLabels(store: StoreContext, id: string, dto: SetTicketLabelsDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, id);
      await mustBeInStore('label', dto.label_ids, (ids) => tx.labels.count({ where: { id: { in: ids } } }));

      await tx.ticket_labels.deleteMany({ where: { ticket_id: id } });
      await tx.ticket_labels.createMany({
        data: dto.label_ids.map((label_id) => ({ tenant_id: store.tenantId, ticket_id: id, label_id })),
        skipDuplicates: true,
      });
      return tx.tickets.findUniqueOrThrow({ where: { id }, include: TICKET_VIEW });
    });
  }

  // ---------- helpers ----------

  // Every id in the request must belong to this store (see common/same-store.ts)
  private async checkLinks(tx: Tx, dto: Partial<CreateTicketDto>) {
    await mustBeInStore('SLA policy', [dto.sla_policy_id], (ids) => tx.sla_policies.count({ where: { id: { in: ids } } }));
    await mustBeInStore('inbox', [dto.inbox_id], (ids) => tx.inboxes.count({ where: { id: { in: ids } } }));
    await mustBeInStore('contact', [dto.contact_id], (ids) => tx.contacts.count({ where: { id: { in: ids } } }));
    await mustBeInStore('team', [dto.team_id], (ids) => tx.teams.count({ where: { id: { in: ids } } }));
    await mustBeInStore('agent', [dto.assignee_member_id], (ids) => tx.tenant_members.count({ where: { id: { in: ids } } }));
  }

  // Tickets whose messages contain these words (customer messages, replies and notes)
  private async ticketsWithWords(tx: Tx, words: string) {
    const rows = await tx.$queryRaw<{ ticket_id: string }[]>`
      SELECT DISTINCT ticket_id FROM messages
      WHERE kind IN ('incoming', 'outgoing', 'note') AND search @@ websearch_to_tsquery('simple', ${words})
      LIMIT 500`;
    return rows.map((r) => r.ticket_id);
  }

  // Settings → Custom attributes can mark a ticket field as "required before solve"
  private async checkRequiredAttributes(tx: Tx, values: Record<string, unknown>) {
    const required = await tx.custom_attribute_definitions.findMany({ where: { applies_to: 'ticket', required_before_solve: true } });
    const missing = required.filter((a) => values[a.key] == null || values[a.key] === '');
    if (missing.length) throw new BadRequestException(`Fill these before solving: ${missing.map((a) => a.display_name).join(', ')}`);
  }


  // 🔔 "Assigned to you" for the new assignee (follows their notification settings)
  private notifyAssignee(store: StoreContext, ticket: { id: string; number: number; assignee_member_id: string | null }) {
    if (!ticket.assignee_member_id) return;
    return this.notifications.notify({
      tenantId: store.tenantId,
      recipientMemberId: ticket.assignee_member_id,
      type: 'assigned',
      ticket: { id: ticket.id, number: ticket.number },
      actor: { memberId: store.memberId, name: store.name },
      body: `Assigned ticket #${ticket.number} to you`,
    });
  }
}

/** v2: the AI was muted on this chat (junk messages); giving the chat back to the AI turns it on again */
function withoutMuted(attrs: Prisma.JsonObject | null | undefined): Prisma.JsonObject {
  const { ai_muted: _muted, ...rest } = (attrs ?? {}) as Prisma.JsonObject;
  return rest;
}
