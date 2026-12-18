import { Controller, Get, Query } from '@nestjs/common';
import { Store, StoreContext } from '../../common/decorators';
import { BreakdownQuery, RangeQuery, SeriesQuery } from './reports.dto';
import { ReportsService } from './reports.service';

// Reports (administrators, or a custom role with "See reports"). Days are in the store's time zone.
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** GET /reports/overview — right now: open, unattended, agents online, traffic of the last 7 days */
  @Get('overview')
  overview(@Store() store: StoreContext) {
    return this.reports.overview(store);
  }

  /** GET /reports/kpis?from=&to= — the 15 KPIs (+ AI accuracy from the audit labels) */
  @Get('kpis')
  kpis(@Store() store: StoreContext, @Query() query: RangeQuery) {
    return this.reports.kpis(store, query);
  }

  /** GET /reports/conversations?from=&to=&group_by=day|week|month */
  @Get('conversations')
  conversations(@Store() store: StoreContext, @Query() query: SeriesQuery) {
    return this.reports.series(store, query);
  }

  /** GET /reports/breakdown?by=agent|label|inbox|team&from=&to= */
  @Get('breakdown')
  breakdown(@Store() store: StoreContext, @Query() query: BreakdownQuery) {
    return this.reports.breakdown(store, query);
  }

  /** GET /reports/csat?from=&to= */
  @Get('csat')
  csat(@Store() store: StoreContext, @Query() query: RangeQuery) {
    return this.reports.csat(store, query);
  }

  /** GET /reports/sla?from=&to= */
  @Get('sla')
  sla(@Store() store: StoreContext, @Query() query: RangeQuery) {
    return this.reports.sla(store, query);
  }
}
