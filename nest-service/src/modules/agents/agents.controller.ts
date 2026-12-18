import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { InviteAgentDto, UpdateAgentDto, UpdateMyStatusDto } from './agents.dto';
import { AgentsService } from './agents.service';

@Controller('agents')
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  /** GET /agents */
  @Get()
  list(@Store() store: StoreContext) {
    return this.agents.list(store);
  }

  /** POST /agents (administrators) { name, email, role } */
  @AdminOnly()
  @Post()
  invite(@Store() store: StoreContext, @Body() dto: InviteAgentDto) {
    return this.agents.invite(store, dto);
  }

  /** PATCH /agents/me { availability, accepts_new_tickets } — your own status */
  /** POST /agents/:id/resend-invite (administrators) */
  @AdminOnly()
  @Post(':id/resend-invite')
  @HttpCode(200)
  resendInvite(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.agents.resendInvite(store, id);
  }

  @Patch('me')
  updateMe(@Store() store: StoreContext, @Body() dto: UpdateMyStatusDto) {
    return this.agents.updateMe(store, dto);
  }

  /** PATCH /agents/:id (administrators) { role, custom_role_id, accepts_new_tickets } */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAgentDto) {
    return this.agents.update(store, id, dto);
  }

  /** DELETE /agents/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.agents.remove(store, id);
  }
}
