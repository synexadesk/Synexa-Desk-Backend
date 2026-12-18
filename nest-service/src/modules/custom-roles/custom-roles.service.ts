import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { CreateCustomRoleDto, UpdateCustomRoleDto } from './custom-roles.dto';

/**
 * Settings → Custom roles. Give one to an agent with PATCH /agents/:id { custom_role_id }.
 * The permissions are checked on every request (common/auth.guard.ts, tickets/ticket-scope.ts).
 */
@Injectable()
export class CustomRolesService {
  constructor(private readonly db: DatabaseService) {}

  /** The roles, with how many agents have each */
  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.custom_roles.findMany({ include: { _count: { select: { tenant_members: true } } }, orderBy: { name: 'asc' } }),
    );
  }

  create(store: StoreContext, dto: CreateCustomRoleDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.custom_roles.create({ data: { ...dto, permissions: [...new Set(dto.permissions)], tenant_id: store.tenantId } }));
  }

  update(store: StoreContext, id: string, dto: UpdateCustomRoleDto) {
    const data = dto.permissions ? { ...dto, permissions: [...new Set(dto.permissions)] } : dto;
    return this.db.forTenant(store.tenantId, (tx) => tx.custom_roles.update({ where: { id }, data }));
  }

  /** Its agents go back to the plain Agent role */
  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.custom_roles.delete({ where: { id } }));
    return { ok: true };
  }
}
