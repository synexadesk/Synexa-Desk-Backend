import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, ValidateNested } from 'class-validator';
import { CONDITION_ATTRIBUTES, OPERATORS } from './rule-conditions';
import { ACTION_TYPES } from './ticket-actions.service';

export const EVENTS = ['ticket_created', 'ticket_updated', 'ticket_opened', 'message_created'] as const;

// { "type": "add_label", "value": "<label id>" } — also used by macros
export class ActionDto {
  @IsIn(ACTION_TYPES)
  type: (typeof ACTION_TYPES)[number];

  @IsString() @Length(0, 5000)
  value: string;
}

// { "attribute": "message", "operator": "contains", "value": "refund" }
export class ConditionDto {
  @IsIn(CONDITION_ATTRIBUTES)
  attribute: (typeof CONDITION_ATTRIBUTES)[number];

  @IsIn(OPERATORS)
  operator: (typeof OPERATORS)[number];

  @IsString() @Length(0, 500)
  value: string;
}

// POST /automations
export class CreateAutomationDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsString() @Length(0, 500)
  description?: string;

  // When it runs. message_created = a customer wrote (a new message from the customer).
  @IsIn(EVENTS)
  event_name: (typeof EVENTS)[number];

  @IsOptional() @IsIn(['all', 'any'])
  match?: 'all' | 'any';

  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ConditionDto)
  conditions: ConditionDto[];

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ActionDto)
  actions: ActionDto[];

  @IsOptional() @IsBoolean()
  enabled?: boolean;

  @IsOptional() @IsInt()
  position?: number; // rules run from low to high
}

export class UpdateAutomationDto extends PartialType(CreateAutomationDto) {}
