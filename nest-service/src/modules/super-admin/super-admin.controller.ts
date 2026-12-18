import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { CurrentUser, LoggedInUser, SuperAdminOnly } from '../../common/decorators';
import { SuperAdminOverviewService } from './overview.service';
import { SuperAdminSettingsService } from './settings.service';
import { DiagnosticsQuery, SaveSettingsDto } from './super-admin.dto';

// Super Admin: dashboard, settings, monitor. (Accounts, users, bots and apps have their own controllers.)
@SuperAdminOnly()
@Controller('super-admin')
export class SuperAdminController {
  constructor(
    private readonly overview: SuperAdminOverviewService,
    private readonly settings: SuperAdminSettingsService,
  ) {}

  /** GET /super-admin/dashboard — accounts, users, inboxes, tickets + tickets per day */
  @Get('dashboard')
  dashboard() {
    return this.overview.dashboard();
  }

  /** GET /super-admin/settings — all settings pages with their saved values (secrets: only "saved or not") */
  @Get('settings')
  allSettings() {
    return this.settings.all();
  }

  /** PUT /super-admin/settings/:page  { values: { KEY: value } } */
  @Put('settings/:page')
  saveSettings(@Param('page') page: string, @Body() dto: SaveSettingsDto, @CurrentUser() me: LoggedInUser) {
    return this.settings.save(page, dto.values, me.userId);
  }

  /** GET /super-admin/monitor/health — API, database, migrations, live connections, webhooks */
  @Get('monitor/health')
  health() {
    return this.overview.health();
  }

  /** GET /super-admin/monitor/diagnostics?email= — one user's stores and sessions */
  @Get('monitor/diagnostics')
  diagnostics(@Query() query: DiagnosticsQuery) {
    return this.overview.diagnostics(query.email);
  }
}
