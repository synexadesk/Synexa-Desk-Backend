import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { IsId } from '../../common/is-id';

export class InternalContactsDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsId()
  contact_id?: string;
}

export class InternalLabelsDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  label!: string;
}

export class InternalHandoffDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class InternalToolRunDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsOptional()
  @IsId()
  contact_id?: string;

  @IsId()
  tool_id!: string;

  @IsOptional()
  @IsObject()
  arguments?: Record<string, unknown>;
}

// POST /internal/ai/find-order — the AI tool find_order
// The email is optional: without it the customer's saved emails decide (see InternalAiService.findOrder)
export class InternalFindOrderDto {
  @IsId()
  store_id!: string;

  @IsOptional()
  @IsId()
  ticket_id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  order_number!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  email?: string; // an email address, or 1, 2 … = the customer's first, second … saved email
}

// POST /internal/ai/default-email — the customer answered "which email should be your default?"
export class InternalDefaultEmailDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  choice!: string; // 1, 2 … or an email address
}

// POST /internal/ai/knowledge/search — v2: the AI's knowledge search (K1) and scenario search (S), hybrid (meaning + words)
export class InternalKnowledgeSearchDto {
  @IsId()
  store_id!: string;

  @IsId()
  assistant_id!: string;

  @IsString()
  @MaxLength(1000)
  query!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1536)
  @IsNumber({}, { each: true })
  embedding?: number[]; // the query's embedding (text-embedding-3-small); none = keyword search only

  @IsOptional()
  @IsArray()
  @IsIn(['faq', 'document', 'scenario'], { each: true })
  kinds?: ('faq' | 'document' | 'scenario')[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  top_k?: number;
}
