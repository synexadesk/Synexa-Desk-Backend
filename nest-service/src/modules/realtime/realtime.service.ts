import { Injectable } from '@nestjs/common';
import type { Namespace, Server } from 'socket.io';

/**
 * Sends live events to browsers. Rooms:
 *   store:<storeId>      all agents of a store       ticket.created, ticket.updated, message.created
 *   ticket:<ticketId>    agents with the ticket open  message.created, message.updated (ticks)
 *   agent:<memberId>     one agent                   notification.created
 *   visitor:<identityId> one website customer        message.created (agent replies)
 *
 * The service only pushes. Saving always happens through the REST API first.
 */
@Injectable()
export class RealtimeService {
  private agents?: Server;
  private visitors?: Namespace;
  // ticket id → the website visitor (contact_identities id) who is chatting in it. Filled when the visitor writes,
  // so an agent's reply can be pushed to the visitor's browser at once, without looking anything up in the database.
  private readonly visitorByTicket = new Map<string, string>();

  // Called by the gateways when the socket server starts
  attachAgents(server: Server) {
    this.agents = server;
  }
  attachVisitors(namespace: Namespace) {
    this.visitors = namespace;
  }

  toStore(tenantId: string, event: string, data: unknown) {
    this.agents?.to(`store:${tenantId}`).emit(event, data);
  }

  toTicket(ticketId: string, event: string, data: unknown) {
    this.agents?.to(`ticket:${ticketId}`).emit(event, data);
  }

  toAgent(memberId: string, event: string, data: unknown) {
    this.agents?.to(`agent:${memberId}`).emit(event, data);
  }

  toVisitor(identityId: string, event: string, data: unknown) {
    this.visitors?.to(`visitor:${identityId}`).emit(event, data);
  }

  rememberVisitor(ticketId: string, identityId: string) {
    this.visitorByTicket.delete(ticketId); // newest last
    this.visitorByTicket.set(ticketId, identityId);
    if (this.visitorByTicket.size > 5000) this.visitorByTicket.delete(this.visitorByTicket.keys().next().value as string);
  }

  /** Push to the visitor of this ticket, if we know who it is (false = unknown: use the normal delivery) */
  toVisitorOfTicket(ticketId: string, event: string, data: unknown): boolean {
    const identityId = this.visitorByTicket.get(ticketId);
    if (!identityId) return false;
    this.toVisitor(identityId, event, data);
    return true;
  }

  /** Website customers with the chat open right now (Contacts → Active now): their contact_identities ids */
  onlineVisitors(): string[] {
    const rooms = [...(this.visitors?.adapter.rooms.keys() ?? [])];
    return rooms.filter((room) => room.startsWith('visitor:')).map((room) => room.slice('visitor:'.length));
  }

  /** How many browsers are connected right now (Super Admin → Monitor) */
  connections() {
    return { agents: this.agents?.sockets.sockets.size ?? 0, widget_visitors: this.visitors?.sockets.size ?? 0 };
  }

  /** A new message: the ticket list (store room) and the open ticket (ticket room) both update */
  messageCreated(tenantId: string, message: { ticket_id: string }) {
    this.agents?.to(`store:${tenantId}`).to(`ticket:${message.ticket_id}`).emit('message.created', message);
  }
}
