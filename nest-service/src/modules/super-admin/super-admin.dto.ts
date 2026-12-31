import { PartialType } from '@nestjs/mapped-types';
import { StrongPassword } from '../../common/password-rule';
import { IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsObject, IsOptional, IsString, Length, Matches } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { ROLES } from '../../common/values';

// Features a super admin turns on or off per account (same ids as the frontend's STORE_FEATURES)
export const ACCOUNT_FEATURES = ['captain', 'comments', 'campaigns', 'help_center', 'calls'] as const;
export const ACCOUNT_STATUSES = ['active', 'suspended', 'deletion_requested'] as const;
export const PLANS = ['shopify', 'shopify_plus'] as const;

// ---------- Accounts ----------

export class SearchQuery {
  @IsOptional() @IsString()
  search?: string;
}

export class CreateAccountDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsIn(PLANS)
  plan?: (typeof PLANS)[number];
}

export class UpdateAccountDto extends PartialType(CreateAccountDto) {
  @IsOptional() @IsIn(ACCOUNT_STATUSES)
  status?: (typeof ACCOUNT_STATUSES)[number];

  @IsOptional() @IsArray() @IsIn(ACCOUNT_FEATURES, { each: true })
  features?: string[];

  @IsOptional() @IsString() @Length(1, 300)
  reason?: string; // why the status changed (saved in the status history)
}

// Add a person to an account (Chatwoot: "Account users")
export class AddAccountUserDto {
  @IsEmail()
  email: string;

  @IsOptional() @IsString() @Length(1, 100)
  name?: string; // needed when the person has no login yet

  @IsOptional() @IsIn(ROLES)
  role?: (typeof ROLES)[number];
}

// ---------- Users ----------

export class UserListQuery extends PageQuery {
  @IsOptional() @IsString()
  search?: string; // name or email
}

export class CreateUserDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsEmail()
  email: string;

  @IsOptional() @StrongPassword()
  password?: string;

  @IsOptional() @IsBoolean()
  is_super_admin?: boolean;
}

export class UpdateUserDto extends PartialType(CreateUserDto) {
  @IsOptional() @IsString() @Length(0, 100)
  display_name?: string;
}

export class DiagnosticsQuery {
  @IsEmail()
  email: string;
}

// ---------- Agent bots / platform apps ----------

const HTTPS = /^https:\/\//;

export class AgentBotDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsString() @Length(0, 500)
  description?: string;

  @Matches(HTTPS, { message: 'outgoing_url must start with https://' })
  outgoing_url: string;
}

export class UpdateAgentBotDto extends PartialType(AgentBotDto) {}

export class PlatformAppDto {
  @IsString() @Length(1, 100)
  name: string;

  @Matches(HTTPS, { message: 'webhook_url must start with https://' })
  webhook_url: string;
}

export class UpdatePlatformAppDto extends PartialType(PlatformAppDto) {}

// ---------- Settings ----------

// PUT /super-admin/settings/:page  { "values": { "BRAND_NAME": "Acme", "FB_APP_SECRET": "…" } }
export class SaveSettingsDto {
  @IsObject()
  values: Record<string, string | number | boolean | null>;
}

// ---------- Platform banners ----------

export const BANNER_LEVELS = ['info', 'warning', 'critical'] as const;

export class CreateBannerDto {
  @IsString() @Length(1, 500)
  message: string;

  @IsOptional() @IsIn(BANNER_LEVELS)
  level?: (typeof BANNER_LEVELS)[number];

  @IsOptional() @IsBoolean()
  active?: boolean;

  @IsOptional() @IsDateString()
  starts_at?: string;

  @IsOptional() @IsDateString()
  ends_at?: string;
}

export class UpdateBannerDto extends PartialType(CreateBannerDto) {}

// ---------- "Log in as" link ----------

export class RedeemLinkDto {
  @IsString() @Length(10, 2000)
  token: string;
}
