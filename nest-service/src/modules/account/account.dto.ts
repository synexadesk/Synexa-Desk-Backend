import { IsBoolean, IsEmail, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

// PATCH /account — every field is optional, send only what changes
export class UpdateAccountDto {
  @IsOptional() @IsString() @Length(1, 100)
  name?: string;

  @IsOptional() @IsEmail()
  support_email?: string;

  @IsOptional() @IsString()
  language?: string;

  @IsOptional() @IsString() @Length(3, 3)
  currency?: string;

  @IsOptional() @IsString()
  timezone?: string;

  @IsOptional() @IsInt() @Min(0) @Max(90)
  auto_resolve_days?: number;

  @IsOptional() @IsString()
  auto_resolve_message?: string;

  @IsOptional() @IsBoolean()
  continuity_via_email?: boolean;

  @IsOptional() @IsBoolean()
  audio_transcription?: boolean;

  @IsOptional() @IsBoolean()
  urgent_audio_alert?: boolean;
}

// PUT /account/sso — Settings → Security → SAML single sign-on (from your identity provider: Okta, Azure AD, Google…)
export class SsoSettingsDto {
  @IsBoolean()
  enabled: boolean;

  @IsOptional() @IsString() @Matches(/^https:\/\//, { message: 'The SSO URL must start with https://' })
  idp_sso_url?: string | null;

  @IsOptional() @IsString() @Length(0, 20_000)
  idp_certificate?: string | null;
}
