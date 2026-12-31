import { Injectable, Logger } from '@nestjs/common';
import { FileStorage } from '../../common/file-storage';
import { DatabaseService } from '../../database/database.service';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 500; // tickets_past_retention() returns at most this many
const MOST_ROUNDS = 20; // a bigger backlog continues the next day

/**
 * Settings → Account → "Delete finished chats after N days" (0 = off, the default).
 * Once a day: solved / closed chats whose last activity is older than that are deleted (their messages and files go with them),
 * and so are their customers who have no chat left. The store's audit log says how many. Shopify orders are not touched.
 */
@Injectable()
export class RetentionService {
  private readonly log = new Logger('Retention');
  private lastRun = 0;

  constructor(
    private readonly db: DatabaseService,
    private readonly storage: FileStorage,
  ) {}

  /** The timer calls this every minute; the work itself runs once a day */
  async runDaily() {
    if (Date.now() - this.lastRun < ONE_DAY_MS) return;
    this.lastRun = Date.now();
    await this.run();
  }

  async run() {
    let deleted = 0;
    for (let round = 0; round < MOST_ROUNDS; round++) {
      // tickets_past_retention() (migration 021) looks in every store; the deleting is done per store, with RLS on
      const rows = await this.db.$queryRaw<{ tenant_id: string; ticket_id: string }[]>`SELECT * FROM tickets_past_retention()`;
      const byStore = new Map<string, string[]>();
      for (const row of rows) byStore.set(row.tenant_id, [...(byStore.get(row.tenant_id) ?? []), row.ticket_id]);

      let thisRound = 0;
      for (const [tenantId, ticketIds] of byStore) {
        thisRound += await this.deleteChats(tenantId, ticketIds).catch((e) => {
          this.log.warn(`Store ${tenantId}: ${e instanceof Error ? e.message : e}`);
          return 0;
        });
      }
      deleted += thisRound;
      if (rows.length < BATCH || thisRound === 0) break;
    }
    return { deleted };
  }

  private async deleteChats(tenantId: string, ticketIds: string[]) {
    const files = await this.db.forTenant(tenantId, async (tx) => {
      const tickets = await tx.tickets.findMany({ where: { id: { in: ticketIds } }, select: { contact_id: true } });
      const files = await tx.message_attachments.findMany({ where: { messages: { ticket_id: { in: ticketIds } } }, select: { storage_key: true } });
      await tx.tickets.deleteMany({ where: { id: { in: ticketIds } } }); // the messages go with them

      // Their customers go too, when no chat is left for them
      const contactIds = [...new Set(tickets.map((t) => t.contact_id).filter((id): id is string => !!id))];
      const stillChatting = await tx.tickets.findMany({ where: { contact_id: { in: contactIds } }, select: { contact_id: true }, distinct: ['contact_id'] });
      const keep = new Set(stillChatting.map((t) => t.contact_id));
      const customersGone = contactIds.filter((id) => !keep.has(id));
      await tx.contacts.deleteMany({ where: { id: { in: customersGone } } });

      const store = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId }, select: { chat_retention_days: true } });
      await tx.audit_logs.create({
        data: {
          tenant_id: tenantId,
          actor_name: 'Synexa Desk (automatic)',
          action: 'chats.retention_deleted',
          entity_type: 'ticket',
          changes: { chats: ticketIds.length, customers: customersGone.length, older_than_days: store.chat_retention_days },
        },
      });
      return files.map((f) => f.storage_key);
    });

    for (const key of files) await this.storage.remove(key).catch((e) => this.log.error(`File ${key} was not deleted: ${e.message}`));
    return ticketIds.length;
  }
}
