import { Body, Controller, Get, Patch, Put } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { SsoSettingsDto, UpdateAccountDto } from './account.dto';
import { AccountService } from './account.service';

@Controller('account')
export class AccountController {
  constructor(private readonly account: AccountService) {}

  /** GET /account */
  @Get()
  get(@Store() store: StoreContext) {
    return this.account.get(store);
  }

  /** PATCH /account (administrators) */
  @AdminOnly()
  @Patch()
  update(@Store() store: StoreContext, @Body() dto: UpdateAccountDto) {
    return this.account.update(store, dto);
  }

  /** GET /account/sso (administrators) */
  @AdminOnly()
  @Get('sso')
  sso(@Store() store: StoreContext) {
    return this.account.sso(store);
  }

  /** PUT /account/sso  { enabled, idp_sso_url, idp_certificate } (administrators) */
  @AdminOnly()
  @Put('sso')
  saveSso(@Store() store: StoreContext, @Body() dto: SsoSettingsDto) {
    return this.account.saveSso(store, dto);
  }
}
