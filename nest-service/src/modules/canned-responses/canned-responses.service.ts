import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { CreateCannedResponseDto, UpdateCannedResponseDto } from './canned-responses.dto';

// Settings → Canned responses (saved replies)
@Injectable()
export class CannedResponsesService {
  constructor(private readonly db: DatabaseService) {}

  // ?search=track finds "/tracking" and any reply that mentions "track"
  list(store: StoreContext, search?: string) {
    const where = search
      ? { OR: [{ short_code: { contains: search, mode: 'insensitive' as const } }, { content: { contains: search, mode: 'insensitive' as const } }] }
      : {};
    return this.db.forTenant(store.tenantId, (tx) => tx.canned_responses.findMany({ where, orderBy: { short_code: 'asc' } }));
  }

  create(store: StoreContext, dto: CreateCannedResponseDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.canned_responses.create({ data: { ...dto, tenant_id: store.tenantId } }));
  }

  update(store: StoreContext, id: string, dto: UpdateCannedResponseDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.canned_responses.update({ where: { id }, data: dto }));
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.canned_responses.delete({ where: { id } }));
    return { ok: true };
  }
}
