import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, Length, ValidateNested } from 'class-validator';
import { IsId } from '../../common/is-id';
import { ActionDto } from '../automations/automations.dto';
import { EditAddressDto } from '../shopify/shopify.dto';

// POST /macros — personal = only you see it; public = the whole team (administrators make those)
export class CreateMacroDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsIn(['personal', 'public'])
  visibility?: 'personal' | 'public';

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ActionDto)
  actions: ActionDto[];
}

export class UpdateMacroDto extends PartialType(CreateMacroDto) {}

// POST /macros/:id/run  { ticket_id, shipping_address? } (the address only for the macro "edit last order's address")
export class RunMacroDto {
  @IsId()
  ticket_id: string;

  @IsOptional() @ValidateNested() @Type(() => EditAddressDto)
  shipping_address?: EditAddressDto;
}
