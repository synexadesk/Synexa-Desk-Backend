import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsId } from '../../common/is-id';

export const TOOL_METHODS = ['GET', 'POST'] as const;
export const TOOL_AUTH_TYPES = ['none', 'bearer', 'basic', 'api_key'] as const;
export const PARAM_TYPES = ['string', 'number', 'boolean', 'array', 'object'] as const;

export class ToolAuthConfigDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  token?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  password?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  headerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  headerValue?: string;
}

export class ToolHeaderDto {
  @IsString()
  @Length(1, 200)
  name!: string;

  @IsString()
  @MaxLength(2000)
  value!: string;
}

export class ToolParameterDto {
  @IsString()
  @Length(1, 100)
  name!: string;

  @IsIn(PARAM_TYPES)
  type!: (typeof PARAM_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsBoolean()
  required!: boolean;
}

export class CreateToolDto {
  @IsId()
  assistant_id!: string;

  @IsString()
  @Length(1, 100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsIn(TOOL_METHODS)
  method!: (typeof TOOL_METHODS)[number];

  @IsString()
  @Length(8, 2000)
  endpoint_url!: string;

  @IsOptional()
  @IsIn(TOOL_AUTH_TYPES)
  auth_type?: (typeof TOOL_AUTH_TYPES)[number];

  @IsOptional()
  @ValidateNested()
  @Type(() => ToolAuthConfigDto)
  auth_config?: ToolAuthConfigDto;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ToolHeaderDto)
  headers?: ToolHeaderDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ToolParameterDto)
  parameters?: ToolParameterDto[];

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  request_template?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  response_template?: string | null;

  @IsOptional()
  @IsBoolean()
  require_email_verification?: boolean;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateToolDto extends PartialType(OmitType(CreateToolDto, ['assistant_id'] as const)) {}

export class TestToolDto {
  @IsOptional()
  @IsObject()
  params?: Record<string, string | number | boolean>;
}
