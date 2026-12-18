import { Body, Controller, Delete, Get, Headers, HttpCode, Ip, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, LoggedInUser, SuperAdminOnly } from '../../common/decorators';
import { Public } from '../../common/decorators';
import { CreateUserDto, RedeemLinkDto, UpdateUserDto, UserListQuery } from './super-admin.dto';
import { SuperAdminUsersService } from './users.service';

@SuperAdminOnly()
@Controller('super-admin/users')
export class SuperAdminUsersController {
  constructor(private readonly users: SuperAdminUsersService) {}

  /** GET /super-admin/users?search=&page= */
  @Get()
  list(@Query() query: UserListQuery) {
    return this.users.list(query);
  }

  /** GET /super-admin/users/:id — details + stores + active sessions */
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  /** POST /super-admin/users  { name, email, password?, is_super_admin? } */
  @Post()
  create(@Body() dto: CreateUserDto) {
    return this.users.create(dto);
  }

  /** PATCH /super-admin/users/:id  { name?, display_name?, email?, password?, is_super_admin? } */
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() me: LoggedInUser) {
    return this.users.update(id, dto, me.userId);
  }

  /** DELETE /super-admin/users/:id */
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: LoggedInUser) {
    return this.users.remove(id, me.userId);
  }

  /** POST /super-admin/users/:id/impersonate → tokens to use the app as that user */
  @Post(':id/impersonate')
  @HttpCode(200)
  impersonate(@Param('id', ParseUUIDPipe) id: string, @Headers('user-agent') device?: string, @Ip() ip?: string) {
    return this.users.impersonate(id, device, ip);
  }

  /** DELETE /super-admin/users/:id/avatar */
  @Delete(':id/avatar')
  removeAvatar(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.removeAvatar(id);
  }

  /** POST /super-admin/users/:id/test-email — checks the email settings */
  @Post(':id/test-email')
  @HttpCode(200)
  testEmail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: LoggedInUser) {
    return this.users.sendTestEmail(id, me.userId);
  }

  /** POST /super-admin/users/:id/impersonation-link → { url } to open the app as that user (15 minutes, once) */
  @Post(':id/impersonation-link')
  @HttpCode(200)
  impersonationLink(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: LoggedInUser) {
    return this.users.impersonationLink(id, me.userId);
  }

  /** POST /super-admin/users/:id/revoke-sessions — log out everywhere */
  @Post(':id/revoke-sessions')
  @HttpCode(200)
  revokeSessions(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.revokeSessions(id);
  }
}

/** The public page behind an impersonation link (no login: the signed token is the proof) */
@Public()
@Controller('super-admin/impersonation')
export class ImpersonationController {
  constructor(private readonly users: SuperAdminUsersService) {}

  /** POST /super-admin/impersonation/redeem  { token } → login session */
  @Post('redeem')
  @HttpCode(200)
  redeem(@Body() dto: RedeemLinkDto, @Headers('user-agent') device?: string, @Ip() ip?: string) {
    return this.users.redeemLink(dto.token, device, ip);
  }
}
