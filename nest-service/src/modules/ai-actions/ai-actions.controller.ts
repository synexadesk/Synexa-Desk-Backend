import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, LoggedInUser, Store, StoreContext } from '../../common/decorators';
import { ProposalsQueryDto } from './ai-actions.dto';
import { AiActionsService } from './ai-actions.service';

@Controller('captain/proposals')
export class AiActionsController {
  constructor(private readonly proposals: AiActionsService) {}

  /** GET /captain/proposals?ticket_id=… — what the AI suggested on this ticket */
  @Get()
  list(@Store() store: StoreContext, @Query() query: ProposalsQueryDto) {
    return this.proposals.list(store.tenantId, query.ticket_id);
  }

  /** POST /captain/proposals/:id/approve — runs the real Shopify action (administrators, or a role with "Manage orders") */
  @Post(':id/approve')
  approve(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string) {
    return this.proposals.approve(store, user.userId, id);
  }

  @Post(':id/dismiss')
  dismiss(@Store() store: StoreContext, @Param('id') id: string) {
    return this.proposals.dismiss(store, id);
  }
}
