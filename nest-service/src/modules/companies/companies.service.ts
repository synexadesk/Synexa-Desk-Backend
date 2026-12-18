import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { pageArgs, pageResult } from '../../common/pagination';
import { DatabaseService } from '../../database/database.service';
import { CompanyListQuery, CreateCompanyDto, UpdateCompanyDto } from './companies.dto';

/**
 * Contacts → Companies: the businesses your customers work for.
 * A contact joins one with PATCH /contacts/:id { company_id }; a new customer whose work email has
 * the company's domain joins it by themselves (contacts.service.ts).
 */
@Injectable()
export class CompaniesService {
  constructor(private readonly db: DatabaseService) {}

  /** With how many contacts each has */
  list(store: StoreContext, q: CompanyListQuery) {
    const where: Prisma.companiesWhereInput = q.search
      ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { domain: { contains: q.search, mode: 'insensitive' } }] }
      : {};
    return this.db.forTenant(store.tenantId, async (tx) => {
      const total = await tx.companies.count({ where });
      const rows = await tx.companies.findMany({ where, include: { _count: { select: { contacts: true } } }, orderBy: { name: 'asc' }, ...pageArgs(q) });
      return pageResult(rows, total, q);
    });
  }

  /** The company and its contacts */
  get(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.companies.findUniqueOrThrow({
        where: { id },
        include: { contacts: { select: { id: true, name: true, email: true, phone: true }, orderBy: { name: 'asc' } } },
      }),
    );
  }

  create(store: StoreContext, dto: CreateCompanyDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.companies.create({ data: { ...dto, domain: dto.domain || null, tenant_id: store.tenantId } }));
  }

  update(store: StoreContext, id: string, dto: UpdateCompanyDto) {
    const data = dto.domain === '' ? { ...dto, domain: null } : dto;
    return this.db.forTenant(store.tenantId, (tx) => tx.companies.update({ where: { id }, data }));
  }

  /** Its contacts stay, without a company */
  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.companies.delete({ where: { id } }));
    return { ok: true };
  }
}
