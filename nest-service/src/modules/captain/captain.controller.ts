import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Store, StoreContext } from '../../common/decorators';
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

  @Get('summary')
  summary(@Store() store: StoreContext, @Query() query: CaptainSummaryQueryDto) {
    return this.captain.summary(store.tenantId, query);
  }
}
