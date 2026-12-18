import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { UUID_PATTERN } from '../../common/values';
import { AuditLogsService } from './audit-logs.service';

// The settings pages whose changes are written to the audit log: URL part → what it is
const AUDITED: Record<string, string> = {
  account: 'account',
  agents: 'agent',
  teams: 'team',
  inboxes: 'inbox',
  labels: 'label',
  'canned-responses': 'canned_response',
  'custom-attributes': 'custom_attribute',
  'custom-roles': 'custom_role',
  automations: 'automation',
  macros: 'macro',
  'sla-policies': 'sla_policy',
  'assignment-policies': 'assignment_policy',
  templates: 'template',
  webhooks: 'webhook', // /integrations/webhooks (the providers' /webhooks/... calls have no store, so they are never logged)
  'dashboard-apps': 'dashboard_app', // /integrations/dashboard-apps
  assistants: 'captain_assistant',
  tools: 'captain_tool',
  faqs: 'captain_faq',
  documents: 'captain_document',
};
const VERBS: Record<string, string> = { POST: 'created', PATCH: 'updated', PUT: 'updated', DELETE: 'deleted' };
const NOT_SETTINGS = ['me', 'run']; // PATCH /agents/me (your own status), POST /macros/:id/run (using a macro)

/**
 * Every successful settings change made by an administrator → one audit log line.
 *   PATCH /inboxes/:id           → "inbox.updated"
 *   POST  /inboxes/:id/connect   → "inbox.connect"
 *   PUT   /account/sso           → "account.sso"
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly log = new Logger('Audit');

  constructor(private readonly audit: AuditLogsService) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest();
    // Settings → Integrations has two lists inside it: /integrations/webhooks/:id, /integrations/dashboard-apps/:id
    const parts = String(request.path ?? '').split('/').filter(Boolean);
    if (parts[0] === 'internal') return next.handle();
    const [resource, idOrAction, action] =
      parts[0] === 'integrations' || parts[0] === 'captain' ? parts.slice(1) : parts;
    const entityType = AUDITED[resource];
    const verb = VERBS[request.method];
    const isAdmin = request.store?.role === 'administrator';
    if (!entityType || !verb || !isAdmin || NOT_SETTINGS.includes(idOrAction) || NOT_SETTINGS.includes(action)) return next.handle();

    return next.handle().pipe(
      tap((result) => {
        const isId = UUID_PATTERN.test(idOrAction ?? '');
        const id = isId ? idOrAction : result?.id;
        const what = action ?? (idOrAction && !isId ? idOrAction : undefined); // "connect", "sso", "sync"…
        const entry = {
          action: `${entityType}.${what ? what.replace(/-/g, '_') : verb}`,
          entityType,
          entityId: typeof id === 'string' && UUID_PATTERN.test(id) ? id : undefined,
          name: [result?.name, result?.title, result?.short_code, result?.url, request.body?.name, request.body?.title].find((n) => typeof n === 'string'),
          fields: Object.keys(request.body ?? {}),
          userId: request.user.userId,
          ip: request.ip,
          userAgent: request.headers['user-agent'],
        };
        // Written after the answer; a failed log line never breaks the change itself
        this.audit.write(request.store, entry).catch((e) => this.log.warn(`Not logged: ${entry.action}: ${e}`));
      }),
    );
  }
}
