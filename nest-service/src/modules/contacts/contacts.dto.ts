import { PartialType } from '@nestjs/mapped-types';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsObject, IsOptional, IsString, Length, ValidateNested } from 'class-validator';
import { IsId } from '../../common/is-id';
import { PageQuery } from '../../common/pagination';

// GET /contacts?search=sara&label=vip&page=1
export class ContactListQuery extends PageQuery {
  @IsOptional() @IsString()
  search?: string; // name, email or phone

  @IsOptional() @IsString()
  label?: string; // label title, e.g. "vip"

  @IsOptional() @IsString()
  city?: string;

  @IsOptional() @IsId()
  company_id?: string;

  @IsOptional() @IsId()
  segment_id?: string; // Contacts → Segments: only the contacts in this segment
}

export class CreateContactDto {
  @IsString() @Length(1, 200)
  name: string;

  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @IsString() phone?: string | null;
  @IsOptional() @IsString() city?: string | null;
  @IsOptional() @IsString() country?: string | null;
  @IsOptional() @IsId() company_id?: string | null;
  @IsOptional() @IsBoolean() blocked?: boolean;

  // Values for Settings → Custom attributes, e.g. { "customer_tier": "Gold" }
  @IsOptional() @IsObject() custom_attributes?: Prisma.InputJsonObject;
}

export class UpdateContactDto extends PartialType(CreateContactDto) {}

// PUT /contacts/:id/labels  { "label_ids": ["…", "…"] }  (replaces the list)
export class SetContactLabelsDto {
  @IsArray() @IsId({ each: true })
  label_ids: string[];
}

// POST /contacts/:id/notes  { "body": "Prefers WhatsApp" }
export class AddNoteDto {
  @IsString() @Length(1, 5000)
  body: string;
}

// POST /contacts/:id/merge  { other_contact_id } — the other contact is moved into this one, then deleted
export class MergeContactsDto {
  @IsId()
  other_contact_id: string;
}

// One row of a CSV file (read in the browser). Wrong or empty rows are counted, not refused.
export class ImportRowDto {
  @IsOptional() @IsString() @Length(0, 200) name?: string;
  @IsOptional() @IsString() @Length(0, 200) email?: string;
  @IsOptional() @IsString() @Length(0, 50) phone?: string;
  @IsOptional() @IsString() @Length(0, 100) city?: string;
  @IsOptional() @IsString() @Length(0, 100) country?: string;
}

// POST /contacts/import  { file_name, rows: [...] }
export class ImportContactsDto {
  @IsString() @Length(1, 200)
  file_name: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => ImportRowDto)
  rows: ImportRowDto[];
}
