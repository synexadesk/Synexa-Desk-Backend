import { BadRequestException, Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { CreateSlaPolicyDto, UpdateSlaPolicyDto } from './sla.dto';

// Settings → SLA: the policies. (Giving a ticket a policy and keeping its clock: sla-clock.service.ts)
@Injectable()
export class SlaService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.sla_policies.findMany({ orderBy: { name: 'asc' } }));
  }

  create(store: StoreContext, dto: CreateSlaPolicyDto) {
    checkTimes(dto.first_response_minutes, dto.resolution_minutes);
    return this.db.forTenant(store.tenantId, (tx) => tx.sla_policies.create({ data: { ...dto, tenant_id: store.tenantId } }));
  }

  /** Tickets that already have this policy keep their due times; new ones use the new times */
  update(store: StoreContext, id: string, dto: UpdateSlaPolicyDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const before = await tx.sla_policies.findUniqueOrThrow({ where: { id } });
      checkTimes(dto.first_response_minutes ?? before.first_response_minutes, dto.resolution_minutes ?? before.resolution_minutes);
      return tx.sla_policies.update({ where: { id }, data: dto });
    });
  }

  /** Its tickets stop being measured: their clocks are cleared */
  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, async (tx) => {
      await tx.sla_events.deleteMany({ where: { sla_policy_id: id, met_at: null, missed_at: null } });
      await tx.tickets.updateMany({
        where: { sla_policy_id: id },
        data: { first_response_due_at: null, next_response_due_at: null, resolution_due_at: null },
      });
      await tx.sla_policies.delete({ where: { id } });
    });
    return { ok: true };
  }
}

function checkTimes(firstResponse: number, resolution: number) {
  if (resolution < firstResponse) throw new BadRequestException('Resolution time must be at least the first response time');
}
