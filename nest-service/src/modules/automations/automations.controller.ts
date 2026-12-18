import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateAutomationDto, UpdateAutomationDto } from './automations.dto';
import { AutomationsService } from './automations.service';

// Settings → Automation (administrators only)
@AdminOnly()
@Controller('automations')
export class AutomationsController {
  constructor(private readonly automations: AutomationsService) {}

  /** GET /automations */
  @Get()
  list(@Store() store: StoreContext) {
    return this.automations.list(store);
  }

  /** POST /automations  { name, event_name, match, conditions: [...], actions: [...] } */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateAutomationDto) {
    return this.automations.create(store, dto);
  }

  /** PATCH /automations/:id  (e.g. { enabled: false }) */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAutomationDto) {
    return this.automations.update(store, id, dto);
  }

  /** DELETE /automations/:id */
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.automations.remove(store, id);
  }
}
