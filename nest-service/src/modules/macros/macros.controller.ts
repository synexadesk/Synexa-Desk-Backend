import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentUser, LoggedInUser, Store, StoreContext } from '../../common/decorators';
import { CreateMacroDto, RunMacroDto, UpdateMacroDto } from './macros.dto';
import { MacrosService } from './macros.service';

@Controller('macros')
export class MacrosController {
  constructor(private readonly macros: MacrosService) {}

  /** GET /macros — public ones + your own */
  @Get()
  list(@Store() store: StoreContext) {
    return this.macros.list(store);
  }

  /** POST /macros  { name, visibility, actions } */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateMacroDto) {
    return this.macros.create(store, dto);
  }

  /** PATCH /macros/:id */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMacroDto) {
    return this.macros.update(store, id, dto);
  }

  /** DELETE /macros/:id */
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.macros.remove(store, id);
  }

  /** POST /macros/:id/run  { ticket_id } → the updated ticket */
  @Post(':id/run')
  @HttpCode(200)
  run(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RunMacroDto) {
    return this.macros.run(store, user.userId, id, dto);
  }
}
