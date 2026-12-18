import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateCustomRoleDto, UpdateCustomRoleDto } from './custom-roles.dto';
import { CustomRolesService } from './custom-roles.service';

// Settings → Custom roles (administrators only)
@AdminOnly()
@Controller('custom-roles')
export class CustomRolesController {
  constructor(private readonly roles: CustomRolesService) {}

  /** GET /custom-roles */
  @Get()
  list(@Store() store: StoreContext) {
    return this.roles.list(store);
  }

  /** POST /custom-roles  { name, description, permissions: [...] } */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateCustomRoleDto) {
    return this.roles.create(store, dto);
  }

  /** PATCH /custom-roles/:id */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCustomRoleDto) {
    return this.roles.update(store, id, dto);
  }

  /** DELETE /custom-roles/:id */
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.roles.remove(store, id);
  }
}
