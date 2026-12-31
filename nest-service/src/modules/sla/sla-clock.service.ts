import { Injectable } from '@nestjs/common';
import { addWorkingMinutes } from '../../common/business-hours';
import { DatabaseService, Tx } from '../../database/database.service';
import { NotificationsService } from '../notifications/notifications.service';

type Target = 'first_response' | 'next_response' | 'resolution';

const LATE_TEXT: Record<Target, string> = {
  first_response: 'The first reply is late',
  next_response: 'The next reply is late',
  resolution: 'Solving this ticket is late',
};

/**
 * The SLA clock of a ticket. A due time on the ticket = a clock that is running.
 *   first_response  from the ticket's start until the first agent reply
 *   next_response   each time the customer writes again, until the next agent reply
 *   resolution      from the ticket's start until it is solved
 * Every target is also saved in sla_events (met or missed) for Reports → SLA.
 */
@Injectable()
export class SlaClockService {
  constructor(
    private readonly db: DatabaseService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Give a ticket a policy (null = none). The clocks are worked out from the ticket's own times. */
  async apply(tx: Tx, ticketId: string, policyId: string | null) {
    const ticket = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId } });
    await tx.sla_events.deleteMany({ where: { ticket_id: ticketId, met_at: null, missed_at: null } });

    const policy = policyId ? await tx.sla_policies.findUniqueOrThrow({ where: { id: policyId } }) : null;
    const clock = (from: Date, minutes: number) => this.dueAt(tx, ticket.inbox_id, policy!.business_hours_only, from, minutes);
    const isOpen = !['solved', 'closed'].includes(ticket.status);
    const due = {
      first_response: policy && !ticket.first_replied_at ? await clock(ticket.created_at, policy.first_response_minutes) : null,
      next_response:
        policy?.next_response_minutes && ticket.first_replied_at && ticket.waiting_since ? await clock(ticket.waiting_since, policy.next_response_minutes) : null,
      resolution: policy && isOpen ? await clock(ticket.created_at, policy.resolution_minutes) : null,
    };

    await tx.tickets.update({
      where: { id: ticketId },
      data: { sla_policy_id: policyId, first_response_due_at: due.first_response, next_response_due_at: due.next_response, resolution_due_at: due.resolution },
    });
    for (const [target, due_at] of Object.entries(due)) {
      if (due_at) await tx.sla_events.create({ data: { tenant_id: ticket.tenant_id, ticket_id: ticketId, sla_policy_id: policyId, target, due_at } });
    }
  }

  /** An agent replied: the first / next reply clocks stop (met, if they were not missed already) */
  async onAgentReply(tx: Tx, ticketId: string) {
    await this.stop(tx, ticketId, ['first_response', 'next_response']);
    await tx.tickets.update({ where: { id: ticketId }, data: { first_response_due_at: null, next_response_due_at: null } });
  }

  /** The customer wrote again: the next reply clock starts (only after the first reply, and once at a time) */
  async onCustomerMessage(tx: Tx, ticketId: string) {
    const ticket = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId }, include: { sla_policies: true } });
    const minutes = ticket.sla_policies?.next_response_minutes;
    if (!minutes || !ticket.first_replied_at || ticket.next_response_due_at) return;

    const due_at = await this.dueAt(tx, ticket.inbox_id, ticket.sla_policies!.business_hours_only, new Date(), minutes);
    await tx.tickets.update({ where: { id: ticketId }, data: { next_response_due_at: due_at } });
    await tx.sla_events.create({ data: { tenant_id: ticket.tenant_id, ticket_id: ticketId, sla_policy_id: ticket.sla_policy_id, target: 'next_response', due_at } });
  }

  /** Solved or closed: the resolution clock stops */
  async onSolved(tx: Tx, ticketId: string) {
    await this.stop(tx, ticketId, ['resolution']);
    await tx.tickets.update({ where: { id: ticketId }, data: { resolution_due_at: null } });
  }

  /**
   * Every minute (timers.service.ts): targets whose time is up become "missed",
   * and the ticket's agent gets a notification (no agent → the store's administrators).
   */
  async markMissed() {
    // sla_events_overdue() (migration 008) finds late targets in every store
    const late = await this.db.$queryRaw<{ tenant_id: string; event_id: string }[]>`SELECT * FROM sla_events_overdue()`;

    for (const row of late) {
      const { event, recipients } = await this.db.forTenant(row.tenant_id, async (tx) => {
        const event = await tx.sla_events.update({
          where: { id: row.event_id },
          data: { missed_at: new Date() },
          include: { tickets: { select: { id: true, number: true, assignee_member_id: true } } },
        });
        const assignee = event.tickets.assignee_member_id;
        const admins = assignee ? [] : await tx.tenant_members.findMany({ where: { role: 'administrator', invitation_accepted_at: { not: null } }, select: { id: true } });
        return { event, recipients: assignee ? [assignee] : admins.map((a) => a.id) };
      });

      await this.notifications.notifyMany({
        tenantId: row.tenant_id,
        recipientMemberIds: recipients,
        type: 'sla_missed',
        ticket: { id: event.tickets.id, number: event.tickets.number },
        actor: { name: 'Synexa Desk' },
        body: `${LATE_TEXT[event.target as Target]} on ticket #${event.tickets.number}`,
      });
    }
    return { missed: late.length };
  }

  // ---------- helpers ----------

  // Open targets → met now
  private async stop(tx: Tx, ticketId: string, targets: Target[]) {
    await tx.sla_events.updateMany({ where: { ticket_id: ticketId, target: { in: targets }, met_at: null, missed_at: null }, data: { met_at: new Date() } });
  }

  // `minutes` after `from`; with "business hours only", nights and weekends of the ticket's inbox don't count
  private async dueAt(tx: Tx, inboxId: string, businessHoursOnly: boolean, from: Date, minutes: number) {
    if (!businessHoursOnly) return new Date(from.getTime() + minutes * 60_000);
    const inbox = await tx.inboxes.findUniqueOrThrow({ where: { id: inboxId }, include: { inbox_business_hours: true } });
    return addWorkingMinutes(inbox, from, minutes);
  }
}
