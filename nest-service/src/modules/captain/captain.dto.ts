import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsId } from '../../common/is-id';

export const CAPTAIN_OUTCOMES = ['replied', 'drafted', 'handed_off', 'resolved', 'error'] as const;
export type CaptainOutcome = (typeof CAPTAIN_OUTCOMES)[number];

export const SUMMARY_RANGES = ['this_week', 'last_week', 'last_7_days', 'this_month', 'last_month'] as const;

export class CaptainRunQueryDto {
  @IsOptional()
  @IsId()
  ticket_id?: string;
}

export class CaptainSummaryQueryDto {
  @IsOptional()
  @IsId()
  assistant_id?: string;

  @IsOptional()
  @IsIn(SUMMARY_RANGES)
  range?: (typeof SUMMARY_RANGES)[number];
}

// ---------- Playground: test the AI without touching real customers ----------

export class PlaygroundTurnDto {
  @IsIn(['customer', 'assistant'])
  from!: 'customer' | 'assistant';

  @IsString()
  @MaxLength(2000)
  text!: string;
}

export class PlaygroundScenarioDto {
  @IsString() @Length(1, 200) title!: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsString() @Length(1, 2000) instruction!: string;
}

// The "test setup" is optional: what is sent replaces the saved rules / scenarios for this one test
export class PlaygroundDto {
  @IsId()
  assistant_id!: string;

  @IsString()
  @Length(1, 2000)
  message!: string;

  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PlaygroundTurnDto)
  history?: PlaygroundTurnDto[];

  @IsOptional() @IsId()
  ticket_id?: string; // test as the customer of this real ticket (their orders can be read, nothing is changed)

  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) guidelines?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) guardrails?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => PlaygroundScenarioDto)
  scenarios?: PlaygroundScenarioDto[];

  @IsOptional() @IsString() @MaxLength(5000)
  knowledge?: string; // a temporary reference text for this test
}

export class AiSourceDto {
  @IsString()
  type!: string;

  @IsString()
  id!: string;

  @IsOptional()
  @IsString()
  title?: string | null;
}

export class AiToolUsageDto {
  @IsString()
  name!: string;

  @IsBoolean()
  ok!: boolean;

  @IsOptional()
  @IsObject()
  input?: Record<string, unknown> | null;

  @IsOptional()
  @IsString()
  output?: string | null;

  @IsOptional()
  @IsInt()
  ms?: number | null;
}

export class AiGuardStatusDto {
  @IsString()
  input!: string;

  @IsString()
  output!: string;

  @IsOptional()
  @IsString()
  reason?: string | null;
}

export class AiUsageDto {
  @IsOptional()
  @IsString()
  model?: string;

  @IsInt()
  @Min(0)
  input_tokens!: number;

  @IsInt()
  @Min(0)
  output_tokens!: number;

  @IsInt()
  @Min(0)
  latency_ms!: number;
}

export class AiReplyResponseDto {
  @IsString()
  run_id!: string;

  @IsIn(CAPTAIN_OUTCOMES)
  outcome!: CaptainOutcome;

  @IsString()
  text!: string;

  @IsNumber()
  confidence!: number;

  @IsString()
  intent!: string;

  @IsString()
  sentiment!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AiSourceDto)
  sources!: AiSourceDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AiToolUsageDto)
  tools_used!: AiToolUsageDto[];

  @ValidateNested()
  @Type(() => AiGuardStatusDto)
  guard!: AiGuardStatusDto;

  @ValidateNested()
  @Type(() => AiUsageDto)
  usage!: AiUsageDto;

  @IsOptional()
  @IsString()
  error?: string | null;
}
