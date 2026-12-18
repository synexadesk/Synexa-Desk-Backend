import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { NeedsPermission, Store, StoreContext } from '../../common/decorators';
import { CreateSegmentDto } from './segments.dto';
import { SegmentsService } from './segments.service';

@NeedsPermission('contact_manage') // custom roles need "Manage contacts"
@Controller('segments')
export class SegmentsController {
  constructor(private readonly segments: SegmentsService) {}

  /** GET /segments */
  @Get()
  list(@Store() store: StoreContext) {
    return this.segments.list(store);
  }

  /** POST /segments  { name, filter: { label, city, company_id } } */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateSegmentDto) {
    return this.segments.create(store, dto);
  }

  /** DELETE /segments/:id */
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.segments.remove(store, id);
  }
}
