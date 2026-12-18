import { BadRequestException, Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { AttributeListQuery, CreateAttributeDto, UpdateAttributeDto } from './custom-attributes.dto';

// Settings → Custom attributes: extra fields on contacts and tickets (their values live in custom_attributes)
@Injectable()
export class CustomAttributesService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext, q: AttributeListQuery) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.custom_attribute_definitions.findMany({ where: { applies_to: q.applies_to }, orderBy: { created_at: 'asc' } }),
    );
  }

  create(store: StoreContext, dto: CreateAttributeDto) {
    const list_values = cleanList(dto.value_type, dto.list_values);
    checkRules(dto.applies_to, dto.value_type, list_values, dto.required_before_solve);
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.custom_attribute_definitions.create({ data: { ...dto, list_values, tenant_id: store.tenantId } }),
    );
  }

  update(store: StoreContext, id: string, dto: UpdateAttributeDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const before = await tx.custom_attribute_definitions.findUniqueOrThrow({ where: { id } });
      const list_values = dto.list_values ? cleanList(before.value_type, dto.list_values) : before.list_values;
      checkRules(before.applies_to, before.value_type, list_values, dto.required_before_solve ?? before.required_before_solve);
      return tx.custom_attribute_definitions.update({ where: { id }, data: { ...dto, list_values } });
    });
  }

  /** The saved values stay on contacts / tickets; they are just not shown any more */
  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.custom_attribute_definitions.delete({ where: { id } }));
    return { ok: true };
  }
}

// " Gold, gold ,Silver" → ["Gold", "Silver"] (only "list" attributes have choices)
function cleanList(type: string, values: string[] = []) {
  if (type !== 'list') return [];
  const list: string[] = [];
  for (const value of values.map((v) => v.trim())) {
    const isNew = !list.some((v) => v.toLowerCase() === value.toLowerCase());
    if (value && isNew) list.push(value);
  }
  return list;
}

function checkRules(appliesTo: string, type: string, listValues: string[], requiredBeforeSolve?: boolean) {
  if (type === 'list' && listValues.length < 2) throw new BadRequestException('A list needs at least 2 choices');
  if (requiredBeforeSolve && appliesTo !== 'ticket') throw new BadRequestException('Only ticket attributes can be required before solving');
}
