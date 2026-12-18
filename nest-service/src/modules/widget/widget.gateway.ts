import { OnGatewayConnection, OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { RealtimeService } from '../realtime/realtime.service';
import { WidgetService } from './widget.service';

/**
 * Socket.io for website visitors: agent replies arrive here live.
 *   io('http://localhost:4000/widget', { auth: { token: widgetToken, visitor_token } })
 */
@WebSocketGateway({ namespace: '/widget', cors: { origin: true } })
export class WidgetGateway implements OnGatewayInit, OnGatewayConnection {
  constructor(
    private readonly widget: WidgetService,
    private readonly realtime: RealtimeService,
  ) {}

  afterInit(namespace: Namespace) {
    this.realtime.attachVisitors(namespace);
  }

  // A visitor only joins their own room
  async handleConnection(client: Socket) {
    try {
      const { token, visitor_token } = client.handshake.auth ?? {};
      const { identity } = await this.widget.visitor(token, visitor_token, client.handshake.headers.origin);
      await client.join(`visitor:${identity.id}`);
      client.emit('ready');
    } catch {
      client.disconnect(true);
    }
  }
}
