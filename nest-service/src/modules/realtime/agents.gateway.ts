import { OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AccessService } from '../../common/access.service';
import { UUID_PATTERN } from '../../common/values';
import { DatabaseService } from '../../database/database.service';
import { ticketScope } from '../tickets/ticket-scope';
import { RealtimeService } from './realtime.service';

/**
 * Socket.io for agents (the OmniDesk app).
 *
 *   const socket = io('http://localhost:4000', { auth: { token: accessToken, store: storeId } });
 *   socket.emit('ticket.join', { ticket_id });        // when a ticket is opened
 *   socket.on('message.created', (message) => …);
 *   socket.on('ticket.viewers', ({ ticket_id, viewers }) => …);   // who has this ticket open right now
 */
// One socket.io server serves both gateways, and it takes its CORS options from THIS (the first) gateway: the widget's
// own `cors` option is ignored. The widget runs on shop websites (any origin), so the transport must allow any origin.
// This is safe: agents log in with a token in `auth` (not a cookie), and visitors are checked by the widget gateway
// (visitor token + the inbox's allowed_domains).
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class AgentsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;

  constructor(
    private readonly access: AccessService,
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  afterInit(server: Server) {
    this.realtime.attachAgents(server);
  }

  // Same checks as the REST API: a valid login and a store the person works in
  async handleConnection(client: Socket) {
    const store = await this.checkLogin(client).catch(() => null); // e.g. database not reachable for a moment
    if (!store) {
      client.emit('error', { message: 'Please log in and choose a store' });
      client.disconnect(true);
      return;
    }
    client.data.store = store;
    client.data.tickets = new Set<string>(); // the ticket(s) this browser tab has open
    await client.join([`store:${store.tenantId}`, `agent:${store.memberId}`]);
    client.emit('ready', { store: store.tenantId });
  }

  private async checkLogin(client: Socket) {
    const user = await this.access.checkToken(client.handshake.auth?.token);
    return user ? this.access.findStore(user, client.handshake.auth?.store) : null;
  }

  // The tab is closed or the connection is lost: it no longer has its tickets open
  async handleDisconnect(client: Socket) {
    for (const ticketId of (client.data.tickets as Set<string> | undefined) ?? []) await this.announceViewers(ticketId);
  }

  // Only tickets you may see (your store, your inboxes, your role) can be joined. The others with the ticket open hear that you opened it.
  @SubscribeMessage('ticket.join')
  async joinTicket(client: Socket, body: { ticket_id?: string }) {
    const ticketId = body?.ticket_id;
    if (!client.data.store || typeof ticketId !== 'string' || !UUID_PATTERN.test(ticketId)) return { ok: false };
    const store = client.data.store;
    const ticket = await this.db.forTenant(store.tenantId, (tx) => tx.tickets.findFirst({ where: { AND: [{ id: ticketId }, ticketScope(store) ?? {}] }, select: { id: true } }));
    if (!ticket) return { ok: false };
    await client.join(`ticket:${ticketId}`);
    client.data.tickets.add(ticketId);
    await this.announceViewers(ticketId);
    return { ok: true };
  }

  @SubscribeMessage('ticket.leave')
  async leaveTicket(client: Socket, body: { ticket_id?: string }) {
    const ticketId = body?.ticket_id;
    if (typeof ticketId !== 'string') return { ok: true };
    await client.leave(`ticket:${ticketId}`);
    client.data.tickets?.delete(ticketId);
    await this.announceViewers(ticketId);
    return { ok: true };
  }

  /**
   * Tells everyone with this ticket open who has it open now ("Sara is also viewing this ticket").
   * One line per agent, even when they have it open in two tabs.
   */
  private async announceViewers(ticketId: string) {
    const room = `ticket:${ticketId}`;
    const sockets = await this.server.in(room).fetchSockets();
    const viewers = new Map<string, { member_id: string; name: string }>();
    for (const socket of sockets) {
      const store = socket.data.store;
      if (store) viewers.set(store.memberId, { member_id: store.memberId, name: store.name });
    }
    this.server.to(room).emit('ticket.viewers', { ticket_id: ticketId, viewers: [...viewers.values()] });
  }
}
