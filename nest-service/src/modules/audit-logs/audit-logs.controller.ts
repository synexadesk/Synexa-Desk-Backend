import { Controller, Get, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { PageQuery } from '../../common/pagination';
import { AuditLogsService } from './audit-logs.service';

// Settings → Audit logs (administrators only)
@AdminOnly()
@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly audit: AuditLogsService) {}

  /** GET /audit-logs?page=&per_page= */
  @Get()
  list(@Store() store: StoreContext, @Query() query: PageQuery) {
    return this.audit.list(store, query);
  }
}
