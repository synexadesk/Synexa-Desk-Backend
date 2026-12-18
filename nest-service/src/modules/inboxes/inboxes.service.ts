import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService, Tx } from '../../database/database.service';
import { HIDE_SECRETS, startingKey } from '../channels/connect.service';
import { BusinessDayDto, CreateInboxDto, UpdateInboxDto } from './inboxes.dto';
import { PlatformConfig } from '../../common/platform-config';

// Shown with every inbox: its agents and its opening days
const INBOX_VIEW = { inbox_members: { select: { member_id: true } }, inbox_business_hours: { orderBy: { day_of_week: 'asc' } } } as const;

// Settings → Inboxes (one inbox = one channel: WhatsApp, Instagram, email, website chat…)
@Injectable()
export class InboxesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: PlatformConfig,
  ) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.inboxes.findMany({ omit: HIDE_SECRETS, include: INBOX_VIEW, orderBy: { created_at: 'asc' } }));
  }

  get(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id }, omit: HIDE_SECRETS, include: INBOX_VIEW }));
  }

  create(store: StoreContext, dto: CreateInboxDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await this.checkAssistant(tx, dto.assistant_id);
      // The website widget works right away with its token; email can receive forwarded mail right away
      const channelKey = startingKey(dto.channel_type, await this.config.inboundEmailDomain());
      return tx.inboxes.create({
        data: { ...dto, tenant_id: store.tenantId, channel_key: channelKey, connection_status: dto.channel_type === 'web' ? 'connected' : 'pending' },
        omit: HIDE_SECRETS,
      });
    });
  }

  update(store: StoreContext, id: string, { member_ids, business_hours, ...dto }: UpdateInboxDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await this.checkAssistant(tx, dto.assistant_id);
      await tx.inboxes.update({ where: { id }, data: dto });
      if (member_ids) await this.setAgents(tx, store, id, member_ids);
      if (business_hours) await this.setBusinessHours(tx, store, id, business_hours);
      return tx.inboxes.findUniqueOrThrow({ where: { id }, omit: HIDE_SECRETS, include: INBOX_VIEW });
    });
  }

  // An inbox with tickets can't be deleted (the tickets would lose their channel)
  async remove(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tickets = await tx.tickets.count({ where: { inbox_id: id } });
      if (tickets > 0) throw new ConflictException(`This inbox still has ${tickets} tickets`);
      await tx.inboxes.delete({ where: { id } });
      return { ok: true };
    });
  }

  // Collaborators tab: exactly these agents work here
  private async setAgents(tx: Tx, store: StoreContext, inboxId: string, memberIds: string[]) {
    await mustBeInStore('agent', memberIds, (ids) => tx.tenant_members.count({ where: { id: { in: ids } } }));
    await tx.inbox_members.deleteMany({ where: { inbox_id: inboxId } });
    await tx.inbox_members.createMany({ data: memberIds.map((member_id) => ({ tenant_id: store.tenantId, inbox_id: inboxId, member_id })), skipDuplicates: true });
  }

  // Business hours tab: the opening days, saved as one row per day
  private async setBusinessHours(tx: Tx, store: StoreContext, inboxId: string, days: BusinessDayDto[]) {
    const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00Z`); // how Prisma saves a Postgres "time"
    for (const day of days) {
      if (day.is_open && day.closes_at <= day.opens_at) throw new BadRequestException('On an open day, the closing time must be after the opening time');
    }
    await tx.inbox_business_hours.deleteMany({ where: { inbox_id: inboxId } });
    await tx.inbox_business_hours.createMany({
      data: days.map((d) => ({ tenant_id: store.tenantId, inbox_id: inboxId, day_of_week: d.day_of_week, is_open: d.is_open, opens_at: time(d.opens_at), closes_at: time(d.closes_at) })),
      skipDuplicates: true,
    });
  }

  private checkAssistant(tx: Tx, assistantId?: string | null) {
    return mustBeInStore('assistant', [assistantId], (ids) => tx.captain_assistants.count({ where: { id: { in: ids } } }));
  }
}
