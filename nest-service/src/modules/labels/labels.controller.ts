import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateLabelDto, UpdateLabelDto } from './labels.dto';
import { LabelsService } from './labels.service';

@Controller('labels')
export class LabelsController {
  constructor(private readonly labels: LabelsService) {}

  /** GET /labels */
  @Get()
  list(@Store() store: StoreContext) {
    return this.labels.list(store);
  }

  /** POST /labels (administrators) */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateLabelDto) {
    return this.labels.create(store, dto);
  }

  /** PATCH /labels/:id (administrators) */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLabelDto) {
    return this.labels.update(store, id, dto);
  }

  /** DELETE /labels/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.labels.remove(store, id);
  }
}
