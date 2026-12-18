import { PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';
import { SLUG_PATTERN } from '../../common/values';

export class CreateLabelDto {
  @Matches(SLUG_PATTERN, { message: 'title: lowercase letters, numbers, _ and - only (no spaces)' })
  title: string;

  @IsOptional() @IsString()
  description?: string;

  @IsOptional() @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'color: a hex color like #2a78d6' })
  color?: string;

  @IsOptional() @IsBoolean()
  show_in_sidebar?: boolean;
}

export class UpdateLabelDto extends PartialType(CreateLabelDto) {}
