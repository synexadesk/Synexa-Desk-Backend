import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Store, StoreContext } from '../../common/decorators';
import { NotificationListQuery, SetReadDto, SnoozeDto } from './notifications.dto';
import { NotificationsService } from './notifications.service';

// My Inbox: only your own notifications, in the open store
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** GET /notifications?status=all|unread&page= → { data, meta, unread } */
  @Get()
  list(@Store() store: StoreContext, @Query() query: NotificationListQuery) {
    return this.notifications.list(store, query);
  }

  /** PATCH /notifications/:id  { read } */
  @Patch(':id')
  setRead(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetReadDto) {
    return this.notifications.setRead(store, id, dto.read);
  }

  /** POST /notifications/read-all */
  @Post('read-all')
  @HttpCode(200)
  readAll(@Store() store: StoreContext) {
    return this.notifications.readAll(store);
  }

  /** POST /notifications/:id/snooze  { until } — hidden until then */
  @Post(':id/snooze')
  @HttpCode(200)
  snooze(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SnoozeDto) {
    return this.notifications.snooze(store, id, dto.until);
  }

  /** POST /notifications/delete-read — delete all read ones */
  @Post('delete-read')
  @HttpCode(200)
  removeRead(@Store() store: StoreContext) {
    return this.notifications.removeRead(store);
  }

  /** DELETE /notifications/:id */
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.remove(store, id);
  }
}
