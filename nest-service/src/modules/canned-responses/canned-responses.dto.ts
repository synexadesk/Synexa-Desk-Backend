import { PartialType } from '@nestjs/mapped-types';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { SLUG_PATTERN } from '../../common/values';

export class CreateCannedResponseDto {
  // Agents type /short_code in the reply box
  @Matches(SLUG_PATTERN, { message: 'short_code: lowercase letters, numbers, _ and - only (no spaces)' })
  short_code: string;

  @IsString() @Length(1, 5000)
  content: string;
}

export class UpdateCannedResponseDto extends PartialType(CreateCannedResponseDto) {}

export class CannedSearchQuery {
  @IsOptional() @IsString()
  search?: string;
}
