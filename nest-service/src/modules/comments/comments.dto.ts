import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { IsId } from '../../common/is-id';

export const ACTION_TYPES = ['reply', 'assign', 'hide', 'delete', 'ignore', 'resolve', 'restore'] as const;
export type CommentActionType = (typeof ACTION_TYPES)[number];

// GET /comment-review/comments?platforms=instagram,facebook&statuses=new&search=… (the same names the page sends)
export class CommentListQuery {
  @IsOptional() @IsString() platforms?: string; // "instagram,facebook"
  @IsOptional() @IsString() statuses?: string; // "new,assigned"
  @IsOptional() @IsString() intents?: string;
  @IsOptional() @IsString() sentiments?: string;
  @IsOptional() @IsString() confidenceMin?: string;
  @IsOptional() @IsString() confidenceMax?: string;
  @IsOptional() @IsString() postId?: string;
  @IsOptional() @IsString() campaign?: string;
  @IsOptional() @IsString() assignee?: string; // an agent id or "unassigned"
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() dateFrom?: string; // "2026-12-01"
  @IsOptional() @IsString() dateTo?: string;
}

// POST /comment-review/comments/:id/actions  { type, text?, assigneeId? }
export class CommentActionDto {
  @IsIn(ACTION_TYPES)
  type: CommentActionType;

  @IsOptional() @IsString() @Length(0, 2000)
  text?: string; // the public reply

  @IsOptional() @IsId()
  assigneeId?: string | null; // assign: an agent (member) id, null = nobody
}

// POST /comment-review/comments/bulk  { ids, type, assigneeId? }
export class BulkCommentActionDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsId({ each: true })
  ids: string[];

  @IsIn(['assign', 'hide', 'delete', 'ignore', 'resolve'])
  type: 'assign' | 'hide' | 'delete' | 'ignore' | 'resolve';

  @IsOptional() @IsId()
  assigneeId?: string | null;
}

// POST /comment-review/comments/:id/notes  { body }
export class CommentNoteDto {
  @IsString() @Length(1, 2000)
  body: string;
}

// GET /comment-review/audit?actorId=&dateFrom=&dateTo=
export class CommentAuditQuery {
  @IsOptional() @IsString() actorId?: string;
  @IsOptional() @IsString() dateFrom?: string;
  @IsOptional() @IsString() dateTo?: string;
}
