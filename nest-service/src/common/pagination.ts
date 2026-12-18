import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

// ?page=1&per_page=25   (used by every list that can grow large)
export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  per_page = 25;
}

/** Prisma `skip` / `take` for a page */
export const pageArgs = (q: PageQuery) => ({ skip: (q.page - 1) * q.per_page, take: q.per_page });

/** The shape every list returns: { data, meta: { page, per_page, total } } */
export const pageResult = <T>(data: T[], total: number, q: PageQuery) => ({
  data,
  meta: { page: q.page, per_page: q.per_page, total },
});
