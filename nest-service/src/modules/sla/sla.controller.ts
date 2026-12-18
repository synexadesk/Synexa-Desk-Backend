import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateSlaPolicyDto, UpdateSlaPolicyDto } from './sla.dto';
import { SlaService } from './sla.service';

// Settings → SLA. Give a ticket a policy with PATCH /tickets/:id { sla_policy_id }.
@Controller('sla-policies')
export class SlaController {
  constructor(private readonly sla: SlaService) {}

  /** GET /sla-policies */
  @Get()
  list(@Store() store: StoreContext) {
    return this.sla.list(store);
  }

  /** POST /sla-policies (administrators) */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateSlaPolicyDto) {
    return this.sla.create(store, dto);
  }

  /** PATCH /sla-policies/:id (administrators) */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSlaPolicyDto) {
    return this.sla.update(store, id, dto);
  }

  /** DELETE /sla-policies/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.sla.remove(store, id);
  }
}
