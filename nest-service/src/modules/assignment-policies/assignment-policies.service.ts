import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService, Tx } from '../../database/database.service';
import { CreateAssignmentPolicyDto, UpdateAssignmentPolicyDto } from './assignment-policies.dto';

const WITH_INBOXES = { assignment_policy_inboxes: { select: { inbox_id: true } } } as const;

/**
 * Settings → Agent assignment: how auto-assign picks the agent for a new ticket in an inbox.
 * The picking itself is in channels/inbound.service.ts (pickAgent).
 */
@Injectable()
export class AssignmentPoliciesService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.assignment_policies.findMany({ include: WITH_INBOXES, orderBy: { created_at: 'asc' } }));
  }

  create(store: StoreContext, { inbox_ids, ...dto }: CreateAssignmentPolicyDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const policy = await tx.assignment_policies.create({ data: { ...dto, tenant_id: store.tenantId } });
      if (inbox_ids) await this.setInboxes(tx, store, policy.id, inbox_ids);
      return tx.assignment_policies.findUniqueOrThrow({ where: { id: policy.id }, include: WITH_INBOXES });
    });
  }

  update(store: StoreContext, id: string, { inbox_ids, ...dto }: UpdateAssignmentPolicyDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await tx.assignment_policies.update({ where: { id }, data: dto });
      if (inbox_ids) await this.setInboxes(tx, store, id, inbox_ids);
      return tx.assignment_policies.findUniqueOrThrow({ where: { id }, include: WITH_INBOXES });
    });
  }

  /** Its inboxes go back to the default (balanced, no limit) */
  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.assignment_policies.delete({ where: { id } }));
    return { ok: true };
  }

  // This policy's inboxes = exactly these (taken away from any other policy)
  private async setInboxes(tx: Tx, store: StoreContext, policyId: string, inboxIds: string[]) {
    await mustBeInStore('inbox', inboxIds, (ids) => tx.inboxes.count({ where: { id: { in: ids } } }));
    await tx.assignment_policy_inboxes.deleteMany({ where: { OR: [{ policy_id: policyId }, { inbox_id: { in: inboxIds } }] } });
    await tx.assignment_policy_inboxes.createMany({ data: inboxIds.map((inbox_id) => ({ tenant_id: store.tenantId, policy_id: policyId, inbox_id })) });
  }
}
