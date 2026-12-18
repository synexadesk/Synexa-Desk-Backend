import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SuperAdminAccountsController } from './accounts.controller';
import { SuperAdminAccountsService } from './accounts.service';
import { SuperAdminAppsController } from './apps.controller';
import { SuperAdminAppsService } from './apps.service';
import { PlatformBannersController, SuperAdminBannersController } from './banners.controller';
import { PlatformBannersService } from './banners.service';
import { SuperAdminOverviewService } from './overview.service';
import { SuperAdminSettingsService } from './settings.service';
import { SuperAdminController } from './super-admin.controller';
import { ImpersonationController, SuperAdminUsersController } from './users.controller';
import { SuperAdminUsersService } from './users.service';

/**
 * Super Admin (like Chatwoot's /super_admin): the whole installation, all stores.
 * Only users with users.is_super_admin = true (see @SuperAdminOnly in common/decorators.ts).
 *   Dashboard · Accounts · Users · Agent Bots · Platform Apps · Platform Banners · Settings · Monitor
 */
@Module({
  imports: [AuthModule], // "Log in as" starts a session like login does
  controllers: [
    SuperAdminController, SuperAdminAccountsController, SuperAdminUsersController, ImpersonationController,
    SuperAdminAppsController, SuperAdminBannersController, PlatformBannersController,
  ],
  providers: [
    SuperAdminOverviewService, SuperAdminSettingsService, SuperAdminAccountsService, SuperAdminUsersService,
    SuperAdminAppsService, PlatformBannersService,
  ],
})
export class SuperAdminModule {}
