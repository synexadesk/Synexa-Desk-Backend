import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { IsId } from '../../common/is-id';

export const FAQ_STATUSES = ['approved', 'pending'] as const;
export const FAQ_SOURCE_TYPES = ['manual', 'document', 'conversation'] as const;
export const DOC_CREATE_TYPES = ['url', 'text'] as const;

export class FaqQueryDto {
  @IsOptional()
  @IsId()
  assistant_id?: string;

  @IsOptional()
  @IsIn(FAQ_STATUSES)
  status?: (typeof FAQ_STATUSES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
}

export class CreateFaqDto {
  @IsId()
  assistant_id!: string;

  @IsString()
  @Length(1, 2000)
  question!: string;

  @IsString()
  @Length(1, 10000)
  answer!: string;

  @IsOptional()
  @IsIn(FAQ_STATUSES)
  status?: (typeof FAQ_STATUSES)[number];

  @IsOptional()
  @IsIn(FAQ_SOURCE_TYPES)
  source_type?: (typeof FAQ_SOURCE_TYPES)[number];

  @IsOptional()
  @IsId()
  document_id?: string;

  @IsOptional()
  @IsString()
  @Length(2, 10)
  language?: string;
}

export class UpdateFaqDto {
  @IsOptional()
  @IsString()
  @Length(1, 2000)
  question?: string;

  @IsOptional()
  @IsString()
  @Length(1, 10000)
  answer?: string;

  @IsOptional()
  @IsIn(FAQ_STATUSES)
  status?: (typeof FAQ_STATUSES)[number];
}

export class ApproveFaqDto {
  @IsOptional()
  @IsString()
  @Length(1, 2000)
  question?: string;

  @IsOptional()
  @IsString()
  @Length(1, 10000)
  answer?: string;
}

export class DocumentQueryDto {
  @IsOptional()
  @IsId()
  assistant_id?: string;

  @IsOptional()
  @IsIn(['url', 'pdf', 'text'])
  source_type?: 'url' | 'pdf' | 'text';

  @IsOptional()
  @IsIn(['updated', 'needs_update', 'updating', 'failed'])
  sync_status?: 'updated' | 'needs_update' | 'updating' | 'failed';
}

export class CreateDocumentDto {
  @IsId()
  assistant_id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsIn(DOC_CREATE_TYPES)
  source_type!: (typeof DOC_CREATE_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200000)
  content?: string;
}

export class UploadDocumentDto {
  @IsId()
  assistant_id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;
}

export class ResyncKnowledgeDto {
  @IsOptional()
  @IsId()
  assistant_id?: string;
}

export class SearchKnowledgeDto {
  @IsString()
  @Length(1, 500)
  q!: string;

  @IsOptional()
  @IsId()
  assistant_id?: string; // only that assistant's knowledge (none = the whole store)
}
