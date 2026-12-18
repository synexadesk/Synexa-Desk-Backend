import { IsBoolean, IsDateString, IsIn, IsOptional } from 'class-validator';
import { PageQuery } from '../../common/pagination';

// GET /notifications?status=unread&page=1
export class NotificationListQuery extends PageQuery {
  @IsOptional() @IsIn(['all', 'unread'])
  status?: 'all' | 'unread';
}

// PATCH /notifications/:id  { read: true }
export class SetReadDto {
  @IsBoolean()
  read: boolean;
}

// POST /notifications/:id/snooze  { until: "2026-12-07T09:00:00Z" }
export class SnoozeDto {
  @IsDateString()
  until: string;
}
