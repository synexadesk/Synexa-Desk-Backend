import { IsBoolean, IsEmail, IsIn, IsObject, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { StrongPassword } from '../../common/password-rule';

// PATCH /profile — send only what changes. Changing the email needs the current password.
export class UpdateProfileDto {
  @IsOptional() @IsString() @Length(1, 100) name?: string;
  @IsOptional() @IsString() @Length(0, 100) display_name?: string;
  // A link, or a small photo made in the browser ("data:image/jpeg;base64,…", ~20 KB). Empty = no photo.
  @IsOptional() @IsString() @MaxLength(100_000) @Matches(/^$|^https:\/\/|^data:image\/(png|jpeg|webp);base64,/, { message: 'The photo must be an image' })
  avatar_url?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() current_password?: string;

  // Preferences
  @IsOptional() @IsIn(['en', 'ur', 'ar']) ui_language?: string;
  @IsOptional() @IsIn(['small', 'default', 'large']) font_size?: string;
  @IsOptional() @IsIn(['enter', 'cmd_enter']) send_hotkey?: string;
  @IsOptional() @IsString() @Length(0, 1000) signature?: string;
  @IsOptional() @IsBoolean() signature_enabled?: boolean;

  // Notifications → audio alerts
  @IsOptional() @IsIn(['ding', 'bell', 'none']) audio_tone?: string;
  @IsOptional() @IsIn(['all', 'assigned']) audio_events?: string;
  @IsOptional() @IsBoolean() audio_only_when_hidden?: boolean;
}

export class ChangePasswordDto {
  @IsString()
  current_password: string;

  @StrongPassword()
  new_password: string;
}

// PUT /profile/notification-settings  { settings: { ticket_assigned: { email: true, push: true }, … } }
export class NotificationSettingsDto {
  @IsObject()
  settings: Record<string, { email: boolean; push: boolean }>;
}

// Two-factor: the 6-digit code from the authenticator app
export class MfaCodeDto {
  @IsString() @Length(6, 8)
  code: string;
}

export class MfaDisableDto {
  @IsString()
  password: string;
}
