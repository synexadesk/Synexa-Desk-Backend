import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { CreateLabelDto, UpdateLabelDto } from './labels.dto';

// Settings → Labels (used as ticket tags, contact labels and campaign audiences)
@Injectable()
export class LabelsService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.labels.findMany({ orderBy: { title: 'asc' } }));
  }

  create(store: StoreContext, dto: CreateLabelDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.labels.create({ data: { ...dto, tenant_id: store.tenantId } }));
  }

  update(store: StoreContext, id: string, dto: UpdateLabelDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.labels.update({ where: { id }, data: dto }));
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.labels.delete({ where: { id } }));
    return { ok: true };
  }
}
