import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CaptainRunQueryDto, CaptainSummaryQueryDto, PlaygroundDto } from './captain.dto';
import { CaptainService } from './captain.service';

@Controller('captain')
export class CaptainController {
  constructor(private readonly captain: CaptainService) {}

  @Get('runs')
  listRuns(@Store() store: StoreContext, @Query() query: CaptainRunQueryDto) {
    return this.captain.listRuns(store.tenantId, query);
  }

  /** POST /captain/playground — ask the real AI a question as a test (no customer is contacted, tools only read) */
  @Post('playground')
  playground(@Store() store: StoreContext, @Body() dto: PlaygroundDto) {
    return this.captain.playground(store.tenantId, dto);
  }

  /** POST /captain/retry/:ticketId — the Retry button on the note under a chat the AI could not answer */
  @Post('retry/:ticketId')
  retry(@Store() store: StoreContext, @Param('ticketId', ParseUUIDPipe) ticketId: string) {
    return this.captain.retry(store, ticketId);
  }

  /** POST /captain/unblock/:ticketId — an admin turns the AI back on for a chat it was turned off on (v2: suspicious messages) */
  @AdminOnly()
  @Post('unblock/:ticketId')
  unblock(@Store() store: StoreContext, @Param('ticketId', ParseUUIDPipe) ticketId: string) {
    return this.captain.unblock(store, ticketId);
  }

  @Get('summary')
  summary(@Store() store: StoreContext, @Query() query: CaptainSummaryQueryDto) {
    return this.captain.summary(store.tenantId, query);
  }
}
