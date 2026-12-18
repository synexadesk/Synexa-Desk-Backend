import { IsEmail, IsOptional, IsString, Length, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(1)
  password: string;

  // Only when two-factor is on: the 6-digit code from the authenticator app
  @IsOptional()
  @IsString()
  code?: string;
}

export class RefreshDto {
  @IsString()
  refresh_token: string;
}

// ---------- Email links: invite, password reset, sign-up ----------

const PASSWORD_RULE = 'Use at least 8 characters';

// POST /auth/signup — a new store with its first administrator
export class SignupDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsEmail()
  email: string;

  @IsString() @MinLength(8, { message: PASSWORD_RULE })
  password: string;

  @IsString() @Length(1, 100)
  store_name: string;
}

// POST /auth/forgot-password
export class ForgotPasswordDto {
  @IsEmail()
  email: string;
}

// POST /auth/reset-password
export class ResetPasswordDto {
  @IsString() @MinLength(20)
  token: string;

  @IsString() @MinLength(8, { message: PASSWORD_RULE })
  password: string;
}

// GET /auth/invite?token=…
export class InviteTokenQuery {
  @IsString() @MinLength(20)
  token: string;
}

// POST /auth/accept-invite — a password is needed when the person has none yet
export class AcceptInviteDto extends InviteTokenQuery {
  @IsOptional() @IsString() @MinLength(8, { message: PASSWORD_RULE })
  password?: string;

  @IsOptional() @IsString() @Length(1, 100)
  name?: string;
}
