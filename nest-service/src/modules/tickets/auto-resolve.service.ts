import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { OutboundService } from '../channels/outbound.service';
import { CsatService } from '../csat/csat.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SlaClockService } from '../sla/sla-clock.service';
import { addActivity, addSystemReply, addTicketLabel } from './ticket-helpers';
import { TICKET_VIEW } from './tickets.service';
import { TicketEvents } from '../../common/ticket-events';

/**
 * Settings → Account → "Auto-resolve after N days".
 * Open / pending tickets where nothing happened for N days (and the customer is not waiting on us) are solved,
 * with the store's "auto-resolve message" to the customer (if it has one) and the CSAT survey.
 * Runs every minute (timers.service.ts).
 */
@Injectable()
export class AutoResolveService {
  private readonly log = new Logger('AutoResolve');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly outbound: OutboundService,
    private readonly csat: CsatService,
    private readonly sla: SlaClockService,
    private readonly events: TicketEvents,
  ) {}

  async run() {
    // tickets_to_auto_resolve() (migration 008) looks in every store
    const quiet = await this.db.$queryRaw<{ tenant_id: string; ticket_id: string }[]>`SELECT * FROM tickets_to_auto_resolve()`;
    for (const row of quiet) {
      await this.solve(row.tenant_id, row.ticket_id).catch((e) => this.log.warn(`Ticket ${row.ticket_id}: ${e}`));
    }
    return { solved: quiet.length };
  }

  private async solve(tenantId: string, ticketId: string) {
    const { ticket, message } = await this.db.forTenant(tenantId, async (tx) => {
      const store = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId } });
      const ticket = await tx.tickets.update({ where: { id: ticketId }, data: { status: 'solved', solved_at: new Date() }, include: TICKET_VIEW });
      await addActivity(tx, tenantId, ticketId, `Solved automatically: no activity for ${store.auto_resolve_days} days`);
      await this.sla.onSolved(tx, ticketId);
      await addTicketLabel(tx, tenantId, ticketId, 'resolved');

      const message = store.auto_resolve_message && ticket.contact_id ? await addSystemReply(tx, tenantId, ticketId, store.auto_resolve_message) : null;
      return { ticket, message };
    });

    this.realtime.toStore(tenantId, 'ticket.updated', ticket);
    await this.events.emit('ticket_solved', { tenantId, ticketId }); // webhooks
    if (message) {
      this.realtime.messageCreated(tenantId, message);
      await this.outbound.deliver(tenantId, message.id);
    }
    await this.csat.sendSurvey(tenantId, ticketId);
  }
}
