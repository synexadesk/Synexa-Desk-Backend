import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Store, StoreContext } from '../../common/decorators';
import { BulkCommentActionDto, CommentActionDto, CommentAuditQuery, CommentListQuery, CommentNoteDto } from './comments.dto';
import { CommentsService } from './comments.service';

// Comment to review (Instagram / Facebook post comments). Same routes and shapes the page used with its mock.
@Controller('comment-review')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  /** GET /comment-review/meta — posts, agents, campaigns */
  @Get('meta')
  meta(@Store() store: StoreContext) {
    return this.comments.meta(store);
  }

  /** GET /comment-review/comments?platforms=&statuses=&assignee=&search=&dateFrom=&dateTo=… */
  @Get('comments')
  list(@Store() store: StoreContext, @Query() query: CommentListQuery) {
    return this.comments.list(store, query);
  }

  /** POST /comment-review/comments/bulk  { ids, type, assigneeId } */
  @Post('comments/bulk')
  @HttpCode(200)
  bulk(@Store() store: StoreContext, @Body() dto: BulkCommentActionDto) {
    return this.comments.bulk(store, dto);
  }

  /** GET /comment-review/comments/:id — with its post, thread and notes */
  @Get('comments/:id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.comments.get(store, id);
  }

  /** POST /comment-review/comments/:id/actions  { type: reply|assign|hide|delete|ignore|resolve|restore, text?, assigneeId? } */
  @Post('comments/:id/actions')
  @HttpCode(200)
  act(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CommentActionDto) {
    return this.comments.act(store, id, dto);
  }

  /** POST /comment-review/comments/:id/notes  { body } */
  @Post('comments/:id/notes')
  @HttpCode(200)
  addNote(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CommentNoteDto) {
    return this.comments.addNote(store, id, dto.body);
  }

  /** GET /comment-review/audit?actorId=&dateFrom=&dateTo= */
  @Get('audit')
  audit(@Store() store: StoreContext, @Query() query: CommentAuditQuery) {
    return this.comments.audit(store, query);
  }
}
