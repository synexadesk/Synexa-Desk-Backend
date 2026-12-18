import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateDashboardAppDto, CreateWebhookDto, UpdateDashboardAppDto, UpdateWebhookDto } from './integrations.dto';
import { IntegrationsService } from './integrations.service';

// Settings → Integrations
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  // ---------- Webhooks (administrators) ----------

  /** GET /integrations/webhooks */
  @AdminOnly()
  @Get('webhooks')
  listWebhooks(@Store() store: StoreContext) {
    return this.integrations.listWebhooks(store);
  }

  /** POST /integrations/webhooks  { url, events } */
  @AdminOnly()
  @Post('webhooks')
  createWebhook(@Store() store: StoreContext, @Body() dto: CreateWebhookDto) {
    return this.integrations.createWebhook(store, dto);
  }

  @AdminOnly()
  @Patch('webhooks/:id')
  updateWebhook(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWebhookDto) {
    return this.integrations.updateWebhook(store, id, dto);
  }

  @AdminOnly()
  @Delete('webhooks/:id')
  removeWebhook(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.integrations.removeWebhook(store, id);
  }

  /** POST /integrations/webhooks/:id/test → { result: "200 OK" } */
  @AdminOnly()
  @Post('webhooks/:id/test')
  @HttpCode(200)
  testWebhook(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.integrations.testWebhook(store, id);
  }

  // ---------- Dashboard apps (everyone sees them next to the ticket; administrators change them) ----------

  /** GET /integrations/dashboard-apps */
  @Get('dashboard-apps')
  listApps(@Store() store: StoreContext) {
    return this.integrations.listApps(store);
  }

  @AdminOnly()
  @Post('dashboard-apps')
  createApp(@Store() store: StoreContext, @Body() dto: CreateDashboardAppDto) {
    return this.integrations.createApp(store, dto);
  }

  @AdminOnly()
  @Patch('dashboard-apps/:id')
  updateApp(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDashboardAppDto) {
    return this.integrations.updateApp(store, id, dto);
  }

  @AdminOnly()
  @Delete('dashboard-apps/:id')
  removeApp(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.integrations.removeApp(store, id);
  }
}
