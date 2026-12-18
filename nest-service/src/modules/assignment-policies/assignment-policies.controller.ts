import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateAssignmentPolicyDto, UpdateAssignmentPolicyDto } from './assignment-policies.dto';
import { AssignmentPoliciesService } from './assignment-policies.service';

// Settings → Agent assignment (administrators only)
@AdminOnly()
@Controller('assignment-policies')
export class AssignmentPoliciesController {
  constructor(private readonly policies: AssignmentPoliciesService) {}

  /** GET /assignment-policies */
  @Get()
  list(@Store() store: StoreContext) {
    return this.policies.list(store);
  }

  /** POST /assignment-policies  { name, method, agent_capacity, enabled, inbox_ids } */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateAssignmentPolicyDto) {
    return this.policies.create(store, dto);
  }

  /** PATCH /assignment-policies/:id */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAssignmentPolicyDto) {
    return this.policies.update(store, id, dto);
  }

  /** DELETE /assignment-policies/:id */
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.policies.remove(store, id);
  }
}
