import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { CurrentUser, LoggedInUser, NoStore, Store, StoreContext } from '../../common/decorators';
import { ChangePasswordDto, MfaCodeDto, MfaDisableDto, NotificationSettingsDto, UpdateProfileDto } from './profile.dto';
import { ProfileService } from './profile.service';

// Profile settings. Everything is about yourself; only the notification settings depend on the open store.
@Controller('profile')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  /** GET /profile */
  @NoStore()
  @Get()
  get(@CurrentUser() me: LoggedInUser) {
    return this.profile.get(me);
  }

  /** PATCH /profile  { name?, display_name?, avatar_url?, email? + current_password, preferences… } */
  @NoStore()
  @Patch()
  update(@CurrentUser() me: LoggedInUser, @Body() dto: UpdateProfileDto) {
    return this.profile.update(me, dto);
  }

  /** POST /profile/password  { current_password, new_password } — logs out your other sessions */
  @NoStore()
  @Post('password')
  @HttpCode(200)
  changePassword(@CurrentUser() me: LoggedInUser, @Body() dto: ChangePasswordDto) {
    return this.profile.changePassword(me, dto.current_password, dto.new_password);
  }

  /** GET /profile/sessions — where you are logged in */
  @NoStore()
  @Get('sessions')
  sessions(@CurrentUser() me: LoggedInUser) {
    return this.profile.sessions(me);
  }

  /** POST /profile/sessions/end-others */
  @NoStore()
  @Post('sessions/end-others')
  @HttpCode(200)
  endOtherSessions(@CurrentUser() me: LoggedInUser) {
    return this.profile.endOtherSessions(me);
  }

  /** DELETE /profile/sessions/:id */
  @NoStore()
  @Delete('sessions/:id')
  endSession(@CurrentUser() me: LoggedInUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.profile.endSession(me, id);
  }

  /** GET /profile/notification-settings (for the open store) */
  @Get('notification-settings')
  notificationSettings(@Store() store: StoreContext) {
    return this.profile.notificationSettings(store);
  }

  /** PUT /profile/notification-settings  { settings: { ticket_assigned: { email, push }, … } } */
  @Put('notification-settings')
  saveNotificationSettings(@Store() store: StoreContext, @Body() dto: NotificationSettingsDto) {
    return this.profile.saveNotificationSettings(store, dto.settings);
  }

  /** POST /profile/mfa/setup → { secret, otpauth_url } (type the secret into your authenticator app) */
  @NoStore()
  @Post('mfa/setup')
  @HttpCode(200)
  startMfa(@CurrentUser() me: LoggedInUser) {
    return this.profile.startMfa(me);
  }

  /** POST /profile/mfa/enable  { code } — turns two-factor on */
  @NoStore()
  @Post('mfa/enable')
  @HttpCode(200)
  enableMfa(@CurrentUser() me: LoggedInUser, @Body() dto: MfaCodeDto) {
    return this.profile.enableMfa(me, dto.code);
  }

  /** POST /profile/mfa/disable  { password } */
  @NoStore()
  @Post('mfa/disable')
  @HttpCode(200)
  disableMfa(@CurrentUser() me: LoggedInUser, @Body() dto: MfaDisableDto) {
    return this.profile.disableMfa(me, dto.password);
  }

  /** POST /profile/access-token → { token } (shown once) */
  @NoStore()
  @Post('access-token')
  @HttpCode(200)
  newAccessToken(@CurrentUser() me: LoggedInUser) {
    return this.profile.newAccessToken(me);
  }
}
