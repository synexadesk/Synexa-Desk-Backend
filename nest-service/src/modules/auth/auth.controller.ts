import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { CurrentUser, LoggedInUser, NoStore, Public } from '../../common/decorators';
import { AcceptInviteDto, ForgotPasswordDto, InviteTokenQuery, LoginDto, RefreshDto, ResetPasswordDto, SignupDto } from './auth.dto';
import { AuthService } from './auth.service';
import { EmailLinksService } from './email-links.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly links: EmailLinksService,
  ) {}

  /** POST /auth/login  { email, password } → tokens, user, stores */
  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, req.headers['user-agent'], req.ip);
  }

  /** POST /auth/refresh  { refresh_token } → new tokens */
  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refresh_token);
  }

  /** POST /auth/logout → ends this session */
  @NoStore()
  @Post('logout')
  @HttpCode(200)
  logout(@CurrentUser() user: LoggedInUser) {
    return this.auth.logout(user.sessionId);
  }

  /** GET /auth/me → who am I, and which stores can I open */
  @NoStore()
  @Get('me')
  me(@CurrentUser() user: LoggedInUser) {
    return this.auth.me(user.userId);
  }

  // ---------- Without a login: sign up, forgot password, accept an invite ----------

  /** POST /auth/signup  { name, email, password, store_name } → a new store, logged in */
  @Public()
  @Post('signup')
  signup(@Body() dto: SignupDto, @Req() req: Request) {
    return this.auth.signup(dto, req.headers['user-agent'], req.ip);
  }

  /** POST /auth/forgot-password  { email } → emails a reset link (same answer whether the email exists or not) */
  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    return this.links.forgotPassword(dto.email.toLowerCase(), req.ip);
  }

  /** POST /auth/reset-password  { token, password } — the link from the email */
  @Public()
  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.links.resetPassword(dto.token, dto.password);
  }

  /** GET /auth/invite?token=… → who was invited, to which store (for the accept page) */
  @Public()
  @Get('invite')
  invite(@Query() query: InviteTokenQuery) {
    return this.links.inviteInfo(query.token);
  }

  /** POST /auth/accept-invite  { token, password?, name? } → logged in */
  @Public()
  @Post('accept-invite')
  @HttpCode(200)
  acceptInvite(@Body() dto: AcceptInviteDto, @Req() req: Request) {
    return this.links.acceptInvite(dto.token, dto.password, dto.name, req.headers['user-agent'], req.ip);
  }
}
