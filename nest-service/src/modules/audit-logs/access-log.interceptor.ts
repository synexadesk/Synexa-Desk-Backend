import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { UUID_PATTERN } from '../../common/values';
import { AuditEntry, AuditLogsService } from './audit-logs.service';

/** One line per person per customer in this time: scrolling or refreshing a page does not fill the log */
const QUIET_MS = 10 * 60_000;

/**
 * The access log: who OPENED a customer's personal data (name, email, phone, orders). Shopify asks for it.
 * It writes one audit log line per agent and customer, at most one every 10 minutes:
 *   GET /contacts/:id                 → contact.viewed       (the customer's page)
 *   GET /tickets/:id                  → contact.viewed       (a chat shows its customer's name, email and phone)
 *   GET /shopify/orders?contact_id=   → order.viewed         (the customer's orders next to the ticket)
 *   GET /contacts                     → contact.list_viewed  (the contacts list, one line per person)
 * Only people with a store session are logged (not the AI service, webhooks or the website chat visitors).
 * A line never holds personal data: only a ticket number or the customer's id.
 * It is written after the answer is ready and a failure is only logged, so it never slows or breaks the request.
 */
@Injectable()
export class AccessLogInterceptor implements NestInterceptor {
  private readonly log = new Logger('AccessLog');
  private readonly lastWritten = new Map<string, number>(); // "store|person|action|customer" → when the last line was written

  constructor(private readonly audit: AuditLogsService) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest();
    if (request.method !== 'GET' || !request.store || !request.user?.userId) return next.handle();
    const parts = String(request.path ?? '').split('/').filter(Boolean);
    if (parts[0] === 'internal') return next.handle();

    const [area, second] = parts;
    const isId = UUID_PATTERN.test(second ?? '');
    return next.handle().pipe(
      tap((result) => {
        let entry: Pick<AuditEntry, 'action' | 'entityType' | 'entityId' | 'name'> | null = null;
        if (area === 'contacts' && parts.length === 1) entry = { action: 'contact.list_viewed', entityType: 'contact' };
        else if (area === 'contacts' && parts.length === 2 && isId) entry = { action: 'contact.viewed', entityType: 'contact', entityId: second, name: `Contact ${second.slice(0, 8)}` };
        else if (area === 'tickets' && parts.length === 2 && isId && result?.contact_id) entry = { action: 'contact.viewed', entityType: 'contact', entityId: result.contact_id, name: `Ticket #${result.number}` };
        else if (area === 'shopify' && second === 'orders' && parts.length === 2 && UUID_PATTERN.test(request.query?.contact_id ?? '')) {
          entry = { action: 'order.viewed', entityType: 'contact', entityId: request.query.contact_id, name: `Contact ${String(request.query.contact_id).slice(0, 8)}` };
        }
        if (entry && this.isNew(request.store.tenantId, request.user.userId, entry)) {
          this.audit
            .write(request.store, { ...entry, userId: request.user.userId, ip: request.ip, userAgent: request.headers['user-agent'] })
            .catch((e) => this.log.warn(`Not logged: ${entry!.action}: ${e}`));
        }
      }),
    );
  }

  /** false when this person already got a line for this customer a moment ago */
  private isNew(tenantId: string, userId: string, entry: { action: string; entityId?: string }) {
    const key = `${tenantId}|${userId}|${entry.action}|${entry.entityId ?? ''}`;
    const now = Date.now();
    if (now - (this.lastWritten.get(key) ?? 0) < QUIET_MS) return false;
    this.lastWritten.set(key, now);
    if (this.lastWritten.size > 5000) for (const [k, at] of this.lastWritten) if (now - at >= QUIET_MS) this.lastWritten.delete(k);
    return true;
  }
}
