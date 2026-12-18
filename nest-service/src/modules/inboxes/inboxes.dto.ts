import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { IsId } from '../../common/is-id';
import { CHANNEL_TYPES } from '../../common/values';

export class CreateInboxDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsIn(CHANNEL_TYPES)
  channel_type: (typeof CHANNEL_TYPES)[number];

  @IsOptional() @IsId()
  assistant_id?: string | null; // the Captain assistant that answers here

  @IsOptional() @IsBoolean() greeting_enabled?: boolean;
  @IsOptional() @IsString() greeting_message?: string;
  @IsOptional() @IsBoolean() auto_assign?: boolean;

  @IsOptional() @IsBoolean() csat_enabled?: boolean;
  @IsOptional() @IsIn(['emoji', 'star']) csat_display_type?: 'emoji' | 'star';
  @IsOptional() @IsString() csat_message?: string;

  @IsOptional() @IsIn(['off', 'label', 'close']) email_triage_mode?: 'off' | 'label' | 'close'; // email inboxes: spam / non-support triage

  @IsOptional() @IsBoolean() business_hours_enabled?: boolean;
  @IsOptional() @IsString() timezone?: string;
  @IsOptional() @IsString() out_of_office_message?: string;

  // Channel details that are not secret: phone number, page name, website domain…
  @IsOptional() @IsObject() config?: Prisma.InputJsonObject;

  // Website only
  @IsOptional() @IsBoolean() prechat_enabled?: boolean;
  @IsOptional() @IsString() prechat_message?: string;
  @IsOptional() @IsArray() prechat_fields?: Prisma.InputJsonArray;
  @IsOptional() @IsObject() widget_settings?: Prisma.InputJsonObject;
}

// The channel of an inbox can't change after it is created
// One day of the inbox's business hours (0 = Sunday … 6 = Saturday), times like "09:00"
export class BusinessDayDto {
  @IsInt() @Min(0) @Max(6)
  day_of_week: number;

  @IsBoolean()
  is_open: boolean;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'opens_at: a time like 09:00' })
  opens_at: string;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'closes_at: a time like 18:00' })
  closes_at: string;
}

export class UpdateInboxDto extends PartialType(OmitType(CreateInboxDto, ['channel_type'] as const)) {
  // The agents who work in this inbox (auto-assign picks from them; empty = everyone in the store)
  @IsOptional() @IsArray() @IsId({ each: true })
  member_ids?: string[];

  // The opening days (the timezone and on/off are business_hours_enabled and timezone)
  @IsOptional() @IsArray() @ArrayMaxSize(7) @ValidateNested({ each: true }) @Type(() => BusinessDayDto)
  business_hours?: BusinessDayDto[];
}

// POST /inboxes/:id/connect — the provider's keys, e.g. WhatsApp: { "phone_number_id": "…", "access_token": "…" }
export class ConnectInboxDto {
  @IsObject()
  credentials: Record<string, string>;
}

// PUT /inboxes/:id/email-settings — passwords are saved encrypted and never sent back
export class EmailSettingsDto {
  @IsEmail() email_address: string;

  @IsOptional() @IsBoolean() imap_enabled?: boolean;
  @IsOptional() @IsString() imap_address?: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) imap_port?: number;
  @IsOptional() @IsString() imap_login?: string;
  @IsOptional() @IsString() imap_password?: string;
  @IsOptional() @IsBoolean() imap_ssl?: boolean;

  @IsOptional() @IsBoolean() smtp_enabled?: boolean;
  @IsOptional() @IsString() smtp_address?: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) smtp_port?: number;
  @IsOptional() @IsString() smtp_login?: string;
  @IsOptional() @IsString() smtp_password?: string;
  @IsOptional() @IsIn(['ssl', 'starttls']) smtp_encryption?: 'ssl' | 'starttls';
  @IsOptional() @IsString() smtp_domain?: string;
}
