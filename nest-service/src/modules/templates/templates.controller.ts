import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateTemplateDto, SyncTemplatesDto, TemplateListQuery } from './templates.dto';
import { TemplatesService } from './templates.service';

// Settings → Templates (WhatsApp). Everyone can list them (to send one); administrators change them.
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  /** GET /templates?inbox_id= */
  @Get()
  list(@Store() store: StoreContext, @Query() query: TemplateListQuery) {
    return this.templates.list(store, query.inbox_id);
  }

  /** POST /templates  { inbox_id, name, category, language, body } → sent to Meta for review */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateTemplateDto) {
    return this.templates.create(store, dto);
  }

  /** POST /templates/sync  { inbox_id } → the templates and review status from Meta */
  @AdminOnly()
  @Post('sync')
  @HttpCode(200)
  sync(@Store() store: StoreContext, @Body() dto: SyncTemplatesDto) {
    return this.templates.sync(store, dto.inbox_id);
  }

  /** DELETE /templates/:id (also at Meta) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.remove(store, id);
  }
}
