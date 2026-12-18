import { BadRequestException } from '@nestjs/common';

/**
 * A foreign key accepts an id from ANY store, so before saving we check that the ids belong to this store.
 * Inside db.forTenant() rows of other stores are invisible, so the count is lower when an id is foreign or wrong.
 *
 *   await mustBeInStore('label', dto.label_ids, (ids) => tx.labels.count({ where: { id: { in: ids } } }));
 */
export async function mustBeInStore(
  what: string,
  ids: (string | null | undefined)[],
  count: (ids: string[]) => Promise<number>,
) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (wanted.length === 0) return;
  if ((await count(wanted)) !== wanted.length) throw new BadRequestException(`Unknown ${what} id`);
}
