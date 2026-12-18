import { IsIn, IsOptional, Matches } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ?from=2026-12-01&to=2026-12-07 — days in the store's time zone (Settings → Account), both included
export class RangeQuery {
  @Matches(DAY, { message: 'from: a day like 2026-12-01' })
  from: string;

  @Matches(DAY, { message: 'to: a day like 2026-12-07' })
  to: string;
}

// Conversations report: one point per day, week or month
export class SeriesQuery extends RangeQuery {
  @IsOptional() @IsIn(['day', 'week', 'month'])
  group_by?: 'day' | 'week' | 'month';
}

// Agents / Labels / Inbox / Team report
export class BreakdownQuery extends RangeQuery {
  @IsIn(['agent', 'label', 'inbox', 'team'])
  by: 'agent' | 'label' | 'inbox' | 'team';
}
