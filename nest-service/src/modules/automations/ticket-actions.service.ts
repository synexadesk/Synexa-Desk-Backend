import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { messages } from '@prisma/client';
import { mustBeInStore } from '../../common/same-store';
import { TICKET_PRIORITIES, TICKET_STATUSES } from '../../common/values';
import { DatabaseService, Tx } from '../../database/database.service';
import { OutboundService } from '../channels/outbound.service';
import { CsatService } from '../csat/csat.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { addActivity, addSystemReply, autoAssignInTeam, statusDates } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { SHOPIFY_MACRO_ACTIONS } from '../shopify/shopify-actions.service';
import { TOOL_MACRO_ACTIONS } from '../shopify/order-tools.service';

// What automations and macros can do to a ticket. `value` holds an id for agents, teams, labels and SLA policies.
export const ACTION_TYPES = [
  'assign_agent', // value: agent (member) id, "" = unassign
  'assign_team', // value: team id, "" = no team
  'add_label', // value: label id
  'set_priority', // value: low | normal | high | urgent
  'set_status', // value: new | open | pending | on_hold | solved | closed
  'resolve', // no value
  'add_sla', // value: SLA policy id
  'send_message', // value: the text sent to the customer
  'add_note', // value: the text of a private note
  ...SHOPIFY_MACRO_ACTIONS, // only inside a macro (an agent runs them): cancel / refund / address / duplicate on the customer's last order
  ...TOOL_MACRO_ACTIONS, // the same for the other order tools: note / tags, hold, return, discount, store credit
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
export interface TicketAction {
  type: ActionType;
  value: string;
}

/** Who runs the actions: an agent (a macro) or an automation rule (no agent) */
export interface Actor {
  memberId?: string;
  name: string; // "Alex Mercer" or 'Automation "VIP first"'
}

/**
 * Runs a list of actions on one ticket: Settings → Automation (rules) and Macros (run by an agent).
 * Everything is saved together; then live updates, replies, notifications and the CSAT survey go out.
 */
@Injectable()
export class TicketActionsService {
  private readonly log = new Logger('TicketActions');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly outbound: OutboundService,
    private readonly notifications: NotificationsService,
    private readonly sla: SlaClockService,
    private readonly csat: CsatService,
  ) {}

  /** Every id in the actions must be from this store, and every value must make sense */
  async checkActions(tx: Tx, actions: TicketAction[]) {
    const idsOf = (type: ActionType) => actions.filter((a) => a.type === type && a.value).map((a) => a.value);
    await mustBeInStore('agent', idsOf('assign_agent'), (ids) => tx.tenant_members.count({ where: { id: { in: ids } } }));
    await mustBeInStore('team', idsOf('assign_team'), (ids) => tx.teams.count({ where: { id: { in: ids } } }));
    await mustBeInStore('label', idsOf('add_label'), (ids) => tx.labels.count({ where: { id: { in: ids } } }));
    await mustBeInStore('SLA policy', idsOf('add_sla'), (ids) => tx.sla_policies.count({ where: { id: { in: ids } } }));

    for (const action of actions) {
      const wrong =
        (action.type === 'set_priority' && !(TICKET_PRIORITIES as readonly string[]).includes(action.value)) ||
        (action.type === 'set_status' && !(TICKET_STATUSES as readonly string[]).includes(action.value)) ||
        (['add_label', 'add_sla', 'send_message', 'add_note'].includes(action.type) && !action.value.trim());
      if (wrong) throw new BadRequestException(`"${action.type}" needs a valid value`);
    }
  }

  async run(tenantId: string, ticketId: string, actions: TicketAction[], actor: Actor) {
    const { before, newMessages } = await this.db.forTenant(tenantId, async (tx) => {
      await this.checkActions(tx, actions); // ids may have been deleted since the rule was saved
      const before = await tx.tickets.findUniqueOrThrow({ where: { id: ticketId } });
      const newMessages: messages[] = [];
      for (const action of actions) {
        newMessages.push(...(await this.apply(tx, tenantId, ticketId, action, actor)));
      }
      return { before, newMessages };
    });

    // After saving: live updates, replies to the customer, notifications, CSAT
    const ticket = await this.db.forTenant(tenantId, (tx) => tx.tickets.findUniqueOrThrow({ where: { id: ticketId }, include: TICKET_VIEW }));
    this.realtime.toStore(tenantId, 'ticket.updated', ticket);
    for (const message of newMessages) {
      this.realtime.messageCreated(tenantId, message);
      if (message.kind === 'outgoing') await this.outbound.deliver(tenantId, message.id);
    }
    if (ticket.assignee_member_id && ticket.assignee_member_id !== before.assignee_member_id) {
      await this.notifications.notify({
        tenantId,
        recipientMemberId: ticket.assignee_member_id,
        type: 'assigned',
        ticket: { id: ticket.id, number: ticket.number },
        actor: { memberId: actor.memberId, name: actor.name },
        body: `Assigned ticket #${ticket.number} to you`,
      });
    }
    if (ticket.status === 'solved' && before.status !== 'solved') {
      await this.csat.sendSurvey(tenantId, ticketId).catch((e) => this.log.warn(`CSAT for ${ticketId}: ${e}`));
    }
    return ticket;
  }

  // One action. Returns the messages it made (activity lines, notes, replies).
  private async apply(tx: Tx, tenantId: string, ticketId: string, action: TicketAction, actor: Actor): Promise<messages[]> {
    const note = (text: string) => addActivity(tx, tenantId, ticketId, `${actor.name} ${text}`);
    const update = (data: object) => tx.tickets.update({ where: { id: ticketId }, data });

    switch (action.type) {
      case 'assign_agent': {
        const agent = action.value ? await tx.tenant_members.findUniqueOrThrow({ where: { id: action.value }, include: { users: true } }) : null;
        await update({ assignee_member_id: agent?.id ?? null, assigned_to_ai: false });
        return [await note(agent ? `assigned this ticket to ${agent.users.name}` : 'removed the assignee')];
      }
      case 'assign_team': {
        const team = action.value ? await tx.teams.findUniqueOrThrow({ where: { id: action.value } }) : null;
        await update({ team_id: team?.id ?? null });
        const lines = [await note(team ? `assigned this ticket to the team ${team.name}` : 'removed the team')];
        const picked = team ? await autoAssignInTeam(tx, ticketId) : null; // Settings → Teams → Allow auto assignment
        if (picked) lines.push(await addActivity(tx, tenantId, ticketId, `The team gave this ticket to ${picked}`));
        return lines;
      }
      case 'add_label': {
        const label = await tx.labels.findUniqueOrThrow({ where: { id: action.value } });
        await tx.ticket_labels.createMany({ data: [{ tenant_id: tenantId, ticket_id: ticketId, label_id: label.id }], skipDuplicates: true });
        return [await note(`added the label "${label.title}"`)];
      }
      case 'set_priority':
        await update({ priority: action.value });
        return [await note(`changed the priority to ${action.value}`)];
      case 'set_status':
      case 'resolve': {
        const status = action.type === 'resolve' ? 'solved' : action.value;
        await update({ status, ...statusDates(status) });
        if (status === 'solved' || status === 'closed') await this.sla.onSolved(tx, ticketId);
        return [await note(`changed the status to ${status.replace('_', ' ')}`)];
      }
      case 'add_sla': {
        await this.sla.apply(tx, ticketId, action.value);
        const policy = await tx.sla_policies.findUniqueOrThrow({ where: { id: action.value } });
        return [await note(`added the SLA policy "${policy.name}"`)];
      }
      case 'send_message': {
        // From the agent who runs the macro, or (automations) in the store's name
        const reply = actor.memberId
          ? await tx.messages.create({
              data: {
                tenant_id: tenantId,
                ticket_id: ticketId,
                kind: 'outgoing',
                sender_type: 'member',
                sender_member_id: actor.memberId,
                sender_name: actor.name,
                content: action.value,
                delivery_status: 'sending',
              },
            })
          : await addSystemReply(tx, tenantId, ticketId, action.value);
        if (actor.memberId) await this.sla.onAgentReply(tx, ticketId);
        return [reply];
      }
      case 'shopify_cancel_last_order':
      case 'shopify_duplicate_last_order':
      case 'shopify_edit_last_order_address':
      case 'shopify_refund_last_order_shipping':
      case 'shopify_partial_refund_last_order':
      case 'shopify_note_last_order':
      case 'shopify_tag_last_order':
      case 'shopify_hold_last_order':
      case 'shopify_release_last_order':
      case 'shopify_return_last_order':
      case 'shopify_discount_last_order':
      case 'shopify_credit_last_order':
        throw new BadRequestException('Shopify order actions only run inside a macro, by an agent'); // the macro runner does them before this
      case 'add_note':
        return [
          await tx.messages.create({
            data: {
              tenant_id: tenantId,
              ticket_id: ticketId,
              kind: 'note',
              sender_type: actor.memberId ? 'member' : 'system',
              sender_member_id: actor.memberId,
              sender_name: actor.name,
              content: action.value,
            },
          }),
        ];
    }
  }
}
