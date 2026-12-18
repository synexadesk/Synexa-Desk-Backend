import { PartialType } from '@nestjs/mapped-types';
import { ArrayMinSize, IsArray, IsIn, IsOptional, IsString, Length } from 'class-validator';

// What a custom role can allow (the same list as Chatwoot)
export const PERMISSIONS = [
  'conversation_manage', // all tickets
  'conversation_unassigned_manage', // unassigned tickets + their own
  'conversation_participating_manage', // their own + the ones they took part in
  'contact_manage', // Contacts
  'report_manage', // Reports
  'knowledge_base_manage', // Help Center
  'order_manage', // Shopify orders: cancel, refund, change the address, duplicate, new order (migration 015)
] as const;

// POST /custom-roles
export class CreateCustomRoleDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsString() @Length(0, 500)
  description?: string;

  @IsArray() @ArrayMinSize(1, { message: 'Pick at least one permission' }) @IsIn(PERMISSIONS, { each: true })
  permissions: (typeof PERMISSIONS)[number][];
}

export class UpdateCustomRoleDto extends PartialType(CreateCustomRoleDto) {}
