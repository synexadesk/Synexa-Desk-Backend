import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { SuperAdminOnly } from '../../common/decorators';
import { SuperAdminAppsService } from './apps.service';
import { AgentBotDto, PlatformAppDto, UpdateAgentBotDto, UpdatePlatformAppDto } from './super-admin.dto';

@SuperAdminOnly()
@Controller('super-admin')
export class SuperAdminAppsController {
  constructor(private readonly apps: SuperAdminAppsService) {}

  // ---------- Agent bots ----------

  /** GET /super-admin/agent-bots */
  @Get('agent-bots')
  listBots() {
    return this.apps.listBots();
  }

  /** POST /super-admin/agent-bots  { name, description?, outgoing_url } → includes the token (shown once) */
  @Post('agent-bots')
  createBot(@Body() dto: AgentBotDto) {
    return this.apps.createBot(dto);
  }

  /** PATCH /super-admin/agent-bots/:id */
  @Patch('agent-bots/:id')
  updateBot(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAgentBotDto) {
    return this.apps.updateBot(id, dto);
  }

  /** POST /super-admin/agent-bots/:id/token — a new token (shown once) */
  @Post('agent-bots/:id/token')
  @HttpCode(200)
  newBotToken(@Param('id', ParseUUIDPipe) id: string) {
    return this.apps.newBotToken(id);
  }

  /** DELETE /super-admin/agent-bots/:id */
  @Delete('agent-bots/:id')
  removeBot(@Param('id', ParseUUIDPipe) id: string) {
    return this.apps.removeBot(id);
  }

  // ---------- Platform apps ----------

  /** GET /super-admin/platform-apps */
  @Get('platform-apps')
  listApps() {
    return this.apps.listApps();
  }

  /** POST /super-admin/platform-apps  { name, webhook_url } → includes the token (shown once) */
  @Post('platform-apps')
  createApp(@Body() dto: PlatformAppDto) {
    return this.apps.createApp(dto);
  }

  /** PATCH /super-admin/platform-apps/:id */
  @Patch('platform-apps/:id')
  updateApp(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlatformAppDto) {
    return this.apps.updateApp(id, dto);
  }

  /** POST /super-admin/platform-apps/:id/token — a new token (shown once) */
  @Post('platform-apps/:id/token')
  @HttpCode(200)
  newAppToken(@Param('id', ParseUUIDPipe) id: string) {
    return this.apps.newAppToken(id);
  }

  /** DELETE /super-admin/platform-apps/:id */
  @Delete('platform-apps/:id')
  removeApp(@Param('id', ParseUUIDPipe) id: string) {
    return this.apps.removeApp(id);
  }
}
