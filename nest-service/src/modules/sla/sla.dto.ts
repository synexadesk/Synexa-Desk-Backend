import { PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

const ONE_YEAR = 525_600; // minutes

// POST /sla-policies — all times in minutes
export class CreateSlaPolicyDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsString() @Length(0, 500)
  description?: string;

  @IsInt() @Min(1) @Max(ONE_YEAR)
  first_response_minutes: number;

  // Every time the customer writes again, the next reply is due within this time (empty = no target)
  @IsOptional() @IsInt() @Min(1) @Max(ONE_YEAR)
  next_response_minutes?: number | null;

  @IsInt() @Min(1) @Max(ONE_YEAR)
  resolution_minutes: number;

  // true = only the inbox's business hours count (nights and weekends don't)
  @IsOptional() @IsBoolean()
  business_hours_only?: boolean;
}

export class UpdateSlaPolicyDto extends PartialType(CreateSlaPolicyDto) {}
