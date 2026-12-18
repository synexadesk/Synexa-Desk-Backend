import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService } from '../../database/database.service';
import { CreateTeamDto, SetTeamMembersDto, UpdateTeamDto } from './teams.dto';

// A team with the ids of its agents
const TEAM_VIEW = {
  id: true, name: true, description: true, allow_auto_assign: true, created_at: true,
  team_members: { select: { member_id: true } },
} as const;

// Settings → Teams
@Injectable()
export class TeamsService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.teams.findMany({ select: TEAM_VIEW, orderBy: { name: 'asc' } }));
  }

  create(store: StoreContext, dto: CreateTeamDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.teams.create({ data: { ...dto, tenant_id: store.tenantId }, select: TEAM_VIEW }));
  }

  update(store: StoreContext, id: string, dto: UpdateTeamDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.teams.update({ where: { id }, data: dto, select: TEAM_VIEW }));
  }

  // Replace the whole member list in one go
  setMembers(store: StoreContext, id: string, dto: SetTeamMembersDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await tx.teams.findUniqueOrThrow({ where: { id } });
      await mustBeInStore('agent', dto.member_ids, (ids) => tx.tenant_members.count({ where: { id: { in: ids } } }));
      await tx.team_members.deleteMany({ where: { team_id: id } });
      await tx.team_members.createMany({ data: dto.member_ids.map((member_id) => ({ tenant_id: store.tenantId, team_id: id, member_id })) });
      return tx.teams.findUniqueOrThrow({ where: { id }, select: TEAM_VIEW });
    });
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.teams.delete({ where: { id } }));
    return { ok: true };
  }
}
