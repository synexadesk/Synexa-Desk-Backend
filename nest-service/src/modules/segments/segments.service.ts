import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { DatabaseService, Tx } from '../../database/database.service';
import { CreateSegmentDto, SegmentFilterDto } from './segments.dto';

/**
 * Contacts → Segments: saved filters ("VIP customers in Lahore").
 * See the contacts in one with GET /contacts?segment_id=…  (also used for campaign audiences later).
 */
@Injectable()
export class SegmentsService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.segments.findMany({ orderBy: { name: 'asc' } }));
  }

  create(store: StoreContext, dto: CreateSegmentDto) {
    const filter = cleanFilter(dto.filter);
    if (Object.keys(filter).length === 0) throw new BadRequestException('Choose at least one filter (label, city or company)');
    return this.db.forTenant(store.tenantId, async (tx) => {
      if (filter.company_id) await tx.companies.findUniqueOrThrow({ where: { id: filter.company_id } });
      return tx.segments.create({ data: { tenant_id: store.tenantId, name: dto.name, filter, created_by: store.memberId } });
    });
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.segments.delete({ where: { id } }));
    return { ok: true };
  }
}

// { label: "vip", city: "" } → { label: "vip" }
function cleanFilter(filter: SegmentFilterDto) {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (typeof value === 'string' && value.trim()) clean[key] = value.trim();
  }
  return clean;
}

/** A segment's filter as a contacts "where" (used by GET /contacts?segment_id=) */
export async function segmentWhere(tx: Tx, segmentId: string): Promise<Prisma.contactsWhereInput> {
  const segment = await tx.segments.findUniqueOrThrow({ where: { id: segmentId } });
  const filter = segment.filter as SegmentFilterDto;
  return {
    ...(filter.label ? { contact_labels: { some: { labels: { title: filter.label } } } } : {}),
    ...(filter.city ? { city: { equals: filter.city, mode: 'insensitive' } } : {}),
    ...(filter.company_id ? { company_id: filter.company_id } : {}),
  };
}
