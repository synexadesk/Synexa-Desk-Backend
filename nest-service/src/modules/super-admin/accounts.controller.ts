import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, LoggedInUser, SuperAdminOnly } from '../../common/decorators';
import { SuperAdminAccountsService } from './accounts.service';
import { AddAccountUserDto, CreateAccountDto, SearchQuery, UpdateAccountDto } from './super-admin.dto';

@SuperAdminOnly()
@Controller('super-admin/accounts')
export class SuperAdminAccountsController {
  constructor(private readonly accounts: SuperAdminAccountsService) {}

  /** GET /super-admin/accounts?search= — every store */
  @Get()
  list(@Query() query: SearchQuery) {
    return this.accounts.list(query.search);
  }

  /** GET /super-admin/accounts/:id — one store, its people and size */
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.get(id);
  }

  /** POST /super-admin/accounts  { name, plan? } */
  @Post()
  create(@Body() dto: CreateAccountDto) {
    return this.accounts.create(dto);
  }

  /** PATCH /super-admin/accounts/:id  { name?, plan?, status?, features?, reason? } */
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAccountDto, @CurrentUser() me: LoggedInUser) {
    return this.accounts.update(id, dto, me.userId);
  }

  /** DELETE /super-admin/accounts/:id — marks the account for deletion (status deletion_requested) */
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: LoggedInUser) {
    return this.accounts.update(id, { status: 'deletion_requested' }, me.userId);
  }

  /** POST /super-admin/accounts/:id/users  { email, name?, role? } */
  @Post(':id/users')
  addUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddAccountUserDto) {
    return this.accounts.addUser(id, dto);
  }

  /** DELETE /super-admin/accounts/:id/users/:memberId */
  @Delete(':id/users/:memberId')
  removeUser(@Param('id', ParseUUIDPipe) id: string, @Param('memberId', ParseUUIDPipe) memberId: string) {
    return this.accounts.removeUser(id, memberId);
  }
}
