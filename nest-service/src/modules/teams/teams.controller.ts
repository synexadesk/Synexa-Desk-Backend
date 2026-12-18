import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateTeamDto, SetTeamMembersDto, UpdateTeamDto } from './teams.dto';
import { TeamsService } from './teams.service';

@Controller('teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  /** GET /teams */
  @Get()
  list(@Store() store: StoreContext) {
    return this.teams.list(store);
  }

  /** POST /teams (administrators) */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateTeamDto) {
    return this.teams.create(store, dto);
  }

  /** PATCH /teams/:id (administrators) */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTeamDto) {
    return this.teams.update(store, id, dto);
  }

  /** PUT /teams/:id/members (administrators) { member_ids: [...] } */
  @AdminOnly()
  @Put(':id/members')
  setMembers(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetTeamMembersDto) {
    return this.teams.setMembers(store, id, dto);
  }

  /** DELETE /teams/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.remove(store, id);
  }
}
