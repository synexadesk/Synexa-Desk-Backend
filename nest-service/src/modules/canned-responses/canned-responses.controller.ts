import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CannedSearchQuery, CreateCannedResponseDto, UpdateCannedResponseDto } from './canned-responses.dto';
import { CannedResponsesService } from './canned-responses.service';

@Controller('canned-responses')
export class CannedResponsesController {
  constructor(private readonly canned: CannedResponsesService) {}

  /** GET /canned-responses?search=track */
  @Get()
  list(@Store() store: StoreContext, @Query() query: CannedSearchQuery) {
    return this.canned.list(store, query.search);
  }

  /** POST /canned-responses (administrators) */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateCannedResponseDto) {
    return this.canned.create(store, dto);
  }

  /** PATCH /canned-responses/:id (administrators) */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCannedResponseDto) {
    return this.canned.update(store, id, dto);
  }

  /** DELETE /canned-responses/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.canned.remove(store, id);
  }
}
