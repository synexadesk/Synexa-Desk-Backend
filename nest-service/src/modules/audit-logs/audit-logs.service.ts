import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { PageQuery, pageArgs, pageResult } from '../../common/pagination';
import { DatabaseService } from '../../database/database.service';

export interface AuditEntry {
  action: string; // "inbox.created", "agent.deleted", "inbox.connect"
  entityType: string; // "inbox"
  entityId?: string;
  name?: string; // the item's name when known, e.g. the inbox "Support"
  fields?: string[]; // which fields were sent (never their values: they can be passwords or keys)
  userId: string;
  ip?: string;
  userAgent?: string; // the browser or app that made the change
}

// Settings → Audit logs: who changed which setting, and when
@Injectable()
export class AuditLogsService {
  constructor(private readonly db: DatabaseService) {}

  write(store: StoreContext, entry: AuditEntry) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.audit_logs.create({
        data: {
          tenant_id: store.tenantId,
          actor_user_id: entry.userId,
          actor_name: store.name,
          action: entry.action,
          entity_type: entry.entityType,
          entity_id: entry.entityId,
          changes: entry.fields?.length || entry.name ? { fields: entry.fields ?? [], ...(entry.name ? { name: entry.name } : {}) } : undefined,
          ip_address: entry.ip,
          user_agent: entry.userAgent?.slice(0, 300),
        },
      }),
    );
  }

  /** Newest first */
  list(store: StoreContext, q: PageQuery) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const total = await tx.audit_logs.count();
      const rows = await tx.audit_logs.findMany({ orderBy: { created_at: 'desc' }, ...pageArgs(q) });
      return pageResult(rows.map((r) => ({ ...r, id: String(r.id) })), total, q); // the id is a bigint
    });
  }
}
