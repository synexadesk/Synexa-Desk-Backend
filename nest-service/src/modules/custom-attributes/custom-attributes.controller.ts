import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { AttributeListQuery, CreateAttributeDto, UpdateAttributeDto } from './custom-attributes.dto';
import { CustomAttributesService } from './custom-attributes.service';

@Controller('custom-attributes')
export class CustomAttributesController {
  constructor(private readonly attributes: CustomAttributesService) {}

  /** GET /custom-attributes?applies_to=contact|ticket */
  @Get()
  list(@Store() store: StoreContext, @Query() query: AttributeListQuery) {
    return this.attributes.list(store, query);
  }

  /** POST /custom-attributes (administrators) */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateAttributeDto) {
    return this.attributes.create(store, dto);
  }

  /** PATCH /custom-attributes/:id (administrators) */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAttributeDto) {
    return this.attributes.update(store, id, dto);
  }

  /** DELETE /custom-attributes/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.attributes.remove(store, id);
  }
}
