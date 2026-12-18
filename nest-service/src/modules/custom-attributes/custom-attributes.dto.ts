import { OmitType, PartialType } from '@nestjs/mapped-types';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

export const VALUE_TYPES = ['text', 'number', 'link', 'date', 'list', 'checkbox'] as const;

// GET /custom-attributes?applies_to=contact
export class AttributeListQuery {
  @IsOptional() @IsIn(['contact', 'ticket'])
  applies_to?: 'contact' | 'ticket';
}

// POST /custom-attributes
export class CreateAttributeDto {
  @IsIn(['contact', 'ticket'])
  applies_to: 'contact' | 'ticket';

  @IsString() @Length(1, 100)
  display_name: string;

  // Saved in custom_attributes as { [key]: value }; can't change later
  @Matches(/^[a-z0-9_]{1,50}$/, { message: 'key: lowercase letters, numbers and _ only' })
  key: string;

  @IsIn(VALUE_TYPES)
  value_type: (typeof VALUE_TYPES)[number];

  // The choices of a "list" attribute (at least 2)
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true })
  list_values?: string[];

  @IsOptional() @IsString() @Length(0, 500)
  description?: string;

  // Tickets only: must be filled before the ticket can be solved
  @IsOptional() @IsBoolean()
  required_before_solve?: boolean;
}

// PATCH /custom-attributes/:id — the key, the type and contact/ticket can't change
export class UpdateAttributeDto extends PartialType(OmitType(CreateAttributeDto, ['applies_to', 'key', 'value_type'] as const)) {}
