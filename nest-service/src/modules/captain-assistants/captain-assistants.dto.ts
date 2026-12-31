import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsId } from '../../common/is-id';

export const RULE_KINDS = ['guardrail', 'guideline'] as const;
export const INACTIVITY_MODES = ['disabled', 'always', 'review'] as const;
export const ORDER_STATUS_MODES = ['review', 'auto'] as const;
export const ORDER_ACTION_MODES = ['off', 'approval'] as const;
export const AUDIENCE_MODES = ['everyone', 'specific'] as const;
export const AUDIENCE_MATCHES = ['all', 'any'] as const;
export const SCHEDULES = ['always', 'business_hours', 'outside_business_hours'] as const;

export class AudienceConditionDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  @IsIn(['browser_language', 'conversation_language', 'logged_in', 'email', 'name', 'city'])
  attribute!: string;

  @IsString()
  @IsIn(['equal_to', 'not_equal_to', 'contains'])
  operator!: string;

  @IsString()
  value!: string;
}

export class CreateAssistantDto {
  @IsString()
  @Length(1, 120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  product_name?: string;

  @IsOptional()
  @IsString()
  avatar_url?: string | null;

  @IsOptional()
  @IsString()
  instructions?: string;

  @IsOptional()
  @IsBoolean()
  feature_conversation_faqs?: boolean;

  @IsOptional()
  @IsBoolean()
  feature_memories?: boolean;

  @IsOptional()
  @IsBoolean()
  feature_citations?: boolean;

  @IsOptional()
  @IsBoolean()
  feature_contact_attributes?: boolean;

  @IsOptional()
  @IsBoolean()
  review_enabled?: boolean;

  /** "Where is my order?" answers: 'auto' sends at once, 'review' makes a draft first */
  @IsOptional()
  @IsIn(ORDER_STATUS_MODES)
  order_status_mode?: (typeof ORDER_STATUS_MODES)[number];

  /** Can the AI suggest cancelling / refunding an order? 'approval' = it suggests, a person approves with one click */
  @IsOptional()
  @IsIn(ORDER_ACTION_MODES)
  cancel_order_mode?: (typeof ORDER_ACTION_MODES)[number];

  @IsOptional()
  @IsIn(ORDER_ACTION_MODES)
  refund_order_mode?: (typeof ORDER_ACTION_MODES)[number];

  @IsOptional()
  @IsId()
  reviewer_member_id?: string | null;

  @IsOptional()
  @IsBoolean()
  review_by_anyone?: boolean;

  @IsOptional()
  @IsIn(INACTIVITY_MODES)
  inactivity_mode?: (typeof INACTIVITY_MODES)[number];

  @IsOptional()
  @IsInt()
  @Min(1)
  inactivity_minutes?: number;

  @IsOptional()
  @IsBoolean()
  send_resolution_message?: boolean;

  @IsOptional()
  @IsString()
  resolution_message?: string;

  @IsOptional()
  @IsString()
  handoff_message?: string;

  @IsOptional()
  @IsString()
  email_signature_html?: string;

  @IsOptional()
  @IsIn(AUDIENCE_MODES)
  audience_mode?: (typeof AUDIENCE_MODES)[number];

  @IsOptional()
  @IsIn(AUDIENCE_MATCHES)
  audience_match?: (typeof AUDIENCE_MATCHES)[number];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AudienceConditionDto)
  audience_conditions?: AudienceConditionDto[];

  @IsOptional()
  @IsIn(SCHEDULES)
  schedule?: (typeof SCHEDULES)[number];
}

export class UpdateAssistantDto extends PartialType(CreateAssistantDto) {}

export class AttachInboxDto {
  @IsId()
  inbox_id!: string;
}

export class CreateRuleDto {
  @IsIn(RULE_KINDS)
  kind!: (typeof RULE_KINDS)[number];

  @IsOptional()
  @IsString()
  @Length(1, 1000)
  content?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @Length(1, 1000, { each: true })
  contents?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

export class UpdateRuleDto {
  @IsOptional()
  @IsString()
  @Length(1, 1000)
  content?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

export class ReorderRulesDto {
  @IsIn(RULE_KINDS)
  kind!: (typeof RULE_KINDS)[number];

  @IsArray()
  @ArrayMinSize(1)
  @IsId({ each: true })
  rule_ids!: string[];
}

export class CreateScenarioDto {
  @IsString()
  @Length(1, 200)
  title!: string;

  @IsString()
  @Length(1, 1000)
  description!: string;

  @IsString()
  @Length(1, 10000)
  instruction!: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

export class UpdateScenarioDto extends PartialType(OmitType(CreateScenarioDto, [] as const)) {}

export class ReorderScenariosDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsId({ each: true })
  scenario_ids!: string[];
}
