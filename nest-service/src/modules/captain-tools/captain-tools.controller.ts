import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateToolDto, TestToolDto, UpdateToolDto } from './captain-tools.dto';
import { CaptainToolsService } from './captain-tools.service';

@Controller('captain/tools')
export class CaptainToolsController {
  constructor(private readonly tools: CaptainToolsService) {}

  @Get()
  list(@Store() store: StoreContext, @Query('assistant_id') assistantId?: string) {
    return this.tools.list(store.tenantId, assistantId);
  }

  @Get(':id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.tools.get(store.tenantId, id);
  }

  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateToolDto) {
    return this.tools.create(store.tenantId, dto);
  }

  @AdminOnly()
  @Patch(':id')
  update(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateToolDto,
  ) {
    return this.tools.update(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.tools.remove(store.tenantId, id);
  }

  @AdminOnly()
  @Post(':id/test')
  @HttpCode(200)
  test(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TestToolDto,
  ) {
    return this.tools.test(store.tenantId, id, dto);
  }
}
