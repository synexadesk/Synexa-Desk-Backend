import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { Tx } from '../../database/database.service';

/**
 * Which tickets this person may see and work on (null = no limit).
 *
 * 1. Inboxes (Settings → Inboxes → Collaborators), like Chatwoot:
 *    administrators see every inbox; an agent sees the tickets of the inboxes they are a member of,
 *    plus any ticket given to them (so their own tickets never disappear).
 *    An inbox with no agents chosen is open to every agent (the same rule auto-assign uses).
 *
 * 2. Custom roles (Settings → Custom roles) limit it further:
 *    conversation_manage                 all tickets (of their inboxes)
 *    conversation_unassigned_manage      unassigned tickets + their own
 *    conversation_participating_manage   their own + the ones they took part in
 *    none of these                       no tickets
 */
export function ticketScope(store: StoreContext): Prisma.ticketsWhereInput | null {
  if (store.role === 'administrator') return null;

  const mine: Prisma.ticketsWhereInput = { assignee_member_id: store.memberId };
  const myInboxes: Prisma.ticketsWhereInput = {
    OR: [mine, { inboxes: { OR: [{ inbox_members: { some: { member_id: store.memberId } } }, { inbox_members: { none: {} } }] } }],
  };

  const can = (permission: string) => store.permissions?.includes(permission);
  if (!store.permissions || can('conversation_manage')) return myInboxes;

  const allowed: Prisma.ticketsWhereInput[] = [];
  if (can('conversation_unassigned_manage') || can('conversation_participating_manage')) allowed.push(mine);
  if (can('conversation_unassigned_manage')) allowed.push({ assignee_member_id: null });
  if (can('conversation_participating_manage')) allowed.push({ ticket_participants: { some: { member_id: store.memberId } } });
  return allowed.length ? { AND: [myInboxes, { OR: allowed }] } : { id: { in: [] } };
}

/** 404 when the ticket doesn't exist or is outside this person's scope */
export async function mustSeeTicket(tx: Tx, store: StoreContext, ticketId: string) {
  const ticket = await tx.tickets.findFirst({ where: { AND: [{ id: ticketId }, ticketScope(store) ?? {}] } });
  if (!ticket) throw new NotFoundException('Ticket not found');
  return ticket;
}
