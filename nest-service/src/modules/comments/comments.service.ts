import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, social_comment_notes, social_comment_replies, social_comments, social_posts } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { decryptSecrets } from '../../common/security';
import { DatabaseService, Tx } from '../../database/database.service';
import { InboundService } from '../channels/inbound.service';
import { RealtimeService } from '../realtime/realtime.service';
import { BulkCommentActionDto, CommentActionDto, CommentAuditQuery, CommentListQuery } from './comments.dto';
import { deleteComment, replyToComment, setCommentHidden } from './meta-comments';

const STATUS_LABEL: Record<string, string> = { new: 'New', ai_replied: 'AI replied', assigned: 'Assigned', resolved: 'Resolved', hidden: 'Hidden', deleted: 'Deleted' };
// Comments the AI has not looked at (AI is off for now): the page still needs an "AI decision"
const NOT_CHECKED = { intent: 'unclear', sentiment: 'neutral', confidence: 0, action: 'needs_review', ruleId: null, reason: 'Not checked by AI (AI is off for now)' };

const WITH_THREAD = {
  social_comment_replies: { orderBy: { created_at: 'asc' } },
  social_comment_notes: { orderBy: { created_at: 'asc' }, include: { tenant_members: { select: { users: { select: { name: true } } } } } },
} as const;
type CommentRow = social_comments & {
  social_comment_replies: social_comment_replies[];
  social_comment_notes: (social_comment_notes & { tenant_members: { users: { name: string } } | null })[];
};

/** A comment from Meta's webhook (Instagram "comments" / Facebook page "feed") */
interface IncomingComment {
  platform: 'instagram' | 'facebook';
  accountId: string; // the Instagram account / Facebook page (= the inbox's channel key)
  commentId: string;
  postId: string;
  text: string;
  author: { id: string; handle: string; name?: string };
}

/**
 * Comments to review: comments under the store's Instagram and Facebook posts.
 * They come in through Meta's webhook. Agents reply in public, hide, delete (on the platform, for real),
 * assign, resolve and write private notes. (The AI part — sorting and auto-replies — comes later.)
 */
@Injectable()
export class CommentsService {
  private readonly log = new Logger('Comments');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly inbound: InboundService,
  ) {}

  // ---------- Coming in (POST /webhooks/meta) ----------

  /** Saves new comments from a Meta webhook body. Our own replies come back too: those are skipped. */
  async receiveFromMeta(body: any) {
    for (const comment of commentsInWebhook(body)) {
      if (comment.author.id === comment.accountId) continue; // the page / account itself (our replies)
      const ref = await this.inbound.findInbox([comment.platform === 'facebook' ? 'messenger' : 'instagram', 'facebook'], comment.accountId);
      if (!ref) continue; // not connected to any store
      const saved = await this.db.forTenant(ref.tenantId, async (tx) => {
        const post = await tx.social_posts.upsert({
          where: { tenant_id_platform_external_id: { tenant_id: ref.tenantId, platform: comment.platform, external_id: comment.postId } },
          create: { tenant_id: ref.tenantId, inbox_id: ref.inboxId, platform: comment.platform, external_id: comment.postId },
          update: {},
        });
        const exists = await tx.social_comments.findUnique({
          where: { tenant_id_platform_external_id: { tenant_id: ref.tenantId, platform: comment.platform, external_id: comment.commentId } },
        });
        if (exists) return null; // Meta sent it twice
        return tx.social_comments.create({
          data: {
            tenant_id: ref.tenantId,
            post_id: post.id,
            platform: comment.platform,
            external_id: comment.commentId,
            author_handle: comment.author.handle,
            author_name: comment.author.name,
            body: comment.text,
          },
          include: WITH_THREAD,
        });
      });
      if (saved) this.realtime.toStore(ref.tenantId, 'comment.created', toComment(saved));
    }
  }

  // ---------- The page ----------

  /** Posts (for the filters), agents (to assign) and campaigns */
  meta(store: StoreContext) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const posts = await tx.social_posts.findMany({ orderBy: { created_at: 'desc' }, take: 200 });
      const agents = await tx.tenant_members.findMany({ where: { invitation_accepted_at: { not: null } }, select: { id: true, role: true, users: { select: { name: true, avatar_url: true } } } });
      return {
        posts: posts.map(toPost),
        agents: agents.map((a) => ({
          id: a.id,
          name: a.users.name,
          initials: a.users.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase(),
          role: a.role === 'administrator' ? 'admin' : 'agent',
          avatarUrl: a.users.avatar_url ?? undefined,
        })),
        campaigns: [...new Set(posts.map((p) => p.campaign).filter((c): c is string => !!c))].sort(),
      };
    });
  }

  list(store: StoreContext, q: CommentListQuery) {
    const listOf = (text?: string) => (text ? text.split(',').filter(Boolean) : []);
    const where: Prisma.social_commentsWhereInput = {};
    if (listOf(q.platforms).length) where.platform = { in: listOf(q.platforms) };
    if (listOf(q.statuses).length) where.status = { in: listOf(q.statuses) };
    if (listOf(q.intents).length) where.ai_intent = { in: listOf(q.intents) };
    if (listOf(q.sentiments).length) where.ai_sentiment = { in: listOf(q.sentiments) };
    if (Number(q.confidenceMin) > 0 || (q.confidenceMax && Number(q.confidenceMax) < 100)) {
      where.ai_confidence = { gte: Number(q.confidenceMin ?? 0), lte: Number(q.confidenceMax ?? 100) };
    }
    if (q.postId) where.post_id = q.postId;
    if (q.campaign) where.social_posts = { campaign: q.campaign };
    if (q.assignee) where.assignee_member_id = q.assignee === 'unassigned' ? null : q.assignee;
    if (q.search) where.OR = [{ body: { contains: q.search, mode: 'insensitive' } }, { author_handle: { contains: q.search, mode: 'insensitive' } }];
    if (q.dateFrom || q.dateTo) {
      where.created_at = { ...(q.dateFrom ? { gte: new Date(q.dateFrom) } : {}), ...(q.dateTo ? { lt: new Date(new Date(q.dateTo).getTime() + 86_400_000) } : {}) };
    }
    return this.db.forTenant(store.tenantId, async (tx) => {
      const rows = await tx.social_comments.findMany({ where, include: WITH_THREAD, orderBy: { created_at: 'desc' }, take: 500 });
      return rows.map(toComment);
    });
  }

  get(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, (tx) => this.detail(tx, id));
  }

  /**
   * One action. The status rules (the same as the page expects):
   *   reply → resolved · assign → assigned (nobody → back to new) · hide → hidden · delete → deleted
   *   ignore / resolve → resolved · restore → a hidden comment shows again (a deleted one can't come back)
   * Reply, hide, delete and restore change the comment on Instagram / Facebook first.
   */
  async act(store: StoreContext, id: string, action: CommentActionDto) {
    const comment = await this.db.forTenant(store.tenantId, (tx) => this.requireComment(tx, id));
    if (comment.status === 'deleted') throw new ConflictException('This comment was deleted on the platform');
    const who = `@${comment.author_handle}`;
    const now = new Date();
    let data: Prisma.social_commentsUncheckedUpdateInput;
    let summary: string;
    let reply: { body: string; external_id?: string } | null = null;

    switch (action.type) {
      case 'reply': {
        const text = action.text?.trim();
        if (!text) throw new BadRequestException('Write the reply first');
        const externalId = await this.onPlatform(store, comment, (platform, token) => replyToComment(platform, comment.external_id, text, token));
        reply = { body: text, external_id: externalId };
        data = { status: 'resolved', resolved_at: now }; // a public reply from a person finishes the comment
        summary = `${comment.status === 'ai_replied' ? 'Overrode the AI and r' : 'R'}eplied publicly to ${who}`;
        break;
      }
      case 'assign': {
        const assigneeId = action.assigneeId ?? null;
        const agent = assigneeId
          ? await this.db.forTenant(store.tenantId, (tx) => tx.tenant_members.findUnique({ where: { id: assigneeId }, select: { users: { select: { name: true } } } }))
          : null;
        if (assigneeId && !agent) throw new BadRequestException('Unknown agent');
        const status = assigneeId && ['new', 'ai_replied'].includes(comment.status) ? 'assigned' : !assigneeId && comment.status === 'assigned' ? 'new' : comment.status;
        data = { assignee_member_id: assigneeId, status };
        summary = agent ? `Assigned ${who}'s comment to ${agent.users.name}` : `Unassigned ${who}'s comment`;
        break;
      }
      case 'hide':
        await this.onPlatform(store, comment, (platform, token) => setCommentHidden(platform, comment.external_id, true, token));
        data = { status: 'hidden' };
        summary = `Hid ${who}'s comment`;
        break;
      case 'delete':
        await this.onPlatform(store, comment, (platform, token) => deleteComment(comment.external_id, token));
        data = { status: 'deleted' };
        summary = `Deleted ${who}'s comment`;
        break;
      case 'ignore':
      case 'resolve':
        if (comment.status === 'resolved') throw new ConflictException('This comment is already resolved');
        data = { status: 'resolved', resolved_at: now };
        summary = comment.status === 'ai_replied' ? `Approved the AI's reply to ${who}` : `Resolved ${who}'s comment`;
        break;
      case 'restore':
        if (comment.status !== 'hidden') throw new ConflictException('Only hidden comments can be shown again');
        await this.onPlatform(store, comment, (platform, token) => setCommentHidden(platform, comment.external_id, false, token));
        data = { status: comment.assignee_member_id ? 'assigned' : 'new' };
        summary = `Showed ${who}'s comment again`;
        break;
    }

    const newStatus = (data.status as string | undefined) ?? comment.status;
    if (newStatus !== comment.status) summary += ` (status: ${STATUS_LABEL[comment.status]} → ${STATUS_LABEL[newStatus]})`;

    const detail = await this.db.forTenant(store.tenantId, async (tx) => {
      await tx.social_comments.update({ where: { id }, data: { ...data, updated_at: now } });
      if (reply) {
        await tx.social_comment_replies.create({
          data: { tenant_id: store.tenantId, comment_id: id, author_kind: 'agent', author_name: store.name, member_id: store.memberId, body: reply.body, external_id: reply.external_id },
        });
      }
      await this.writeAudit(tx, store, id, `comment.${action.type}`, summary);
      return this.detail(tx, id);
    });
    this.realtime.toStore(store.tenantId, 'comment.updated', detail);
    return detail;
  }

  /** The same action on many comments, one after the other (stops at the first one that fails) */
  async bulk(store: StoreContext, dto: BulkCommentActionDto) {
    const deleted = await this.db.forTenant(store.tenantId, (tx) => tx.social_comments.count({ where: { id: { in: dto.ids }, status: 'deleted' } }));
    if (deleted) throw new ConflictException(`${deleted} of the selected comments are already deleted`);
    let updated = 0;
    for (const id of dto.ids) {
      try {
        await this.act(store, id, { type: dto.type, assigneeId: dto.assigneeId });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        throw new BadRequestException(`Done for ${updated} of ${dto.ids.length}. Then: ${reason}`);
      }
      updated++;
    }
    return { updated };
  }

  /** A private note for the team (never on the platform) */
  addNote(store: StoreContext, id: string, body: string) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const comment = await this.requireComment(tx, id);
      await tx.social_comment_notes.create({ data: { tenant_id: store.tenantId, comment_id: id, author_member_id: store.memberId, body: body.trim() } });
      await tx.social_comments.update({ where: { id }, data: { updated_at: new Date() } });
      await this.writeAudit(tx, store, id, 'note.added', `Added an internal note on @${comment.author_handle}'s comment`);
      return this.detail(tx, id);
    });
  }

  /** What people did with comments (newest first) */
  audit(store: StoreContext, q: CommentAuditQuery) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      const rows = await tx.audit_logs.findMany({
        where: {
          entity_type: 'comment',
          ...(q.dateFrom || q.dateTo
            ? { created_at: { ...(q.dateFrom ? { gte: new Date(q.dateFrom) } : {}), ...(q.dateTo ? { lt: new Date(new Date(q.dateTo).getTime() + 86_400_000) } : {}) } }
            : {}),
        },
        orderBy: { created_at: 'desc' },
        take: 300,
      });
      return rows
        .map((r) => {
          const changes = (r.changes ?? {}) as { summary?: string; member_id?: string; role?: string };
          return {
            id: String(r.id),
            actor: { id: changes.member_id ?? '', name: r.actor_name, role: changes.role === 'administrator' ? 'admin' : 'agent' },
            entity: 'comment',
            entityId: r.entity_id,
            action: r.action,
            summary: changes.summary ?? r.action,
            createdAt: r.created_at,
          };
        })
        .filter((r) => !q.actorId || r.actor.id === q.actorId);
    });
  }

  // ---------- helpers ----------

  private async requireComment(tx: Tx, id: string) {
    const comment = await tx.social_comments.findUnique({ where: { id } });
    if (!comment) throw new NotFoundException('Comment not found');
    return comment;
  }

  private async detail(tx: Tx, id: string) {
    const row = await tx.social_comments.findUnique({ where: { id }, include: { ...WITH_THREAD, social_posts: true } });
    if (!row) throw new NotFoundException('Comment not found');
    return { ...toComment(row), post: toPost(row.social_posts) };
  }

  // Runs a Meta call with the page's key. A comment from a disconnected account can't be changed.
  private async onPlatform<T>(store: StoreContext, comment: social_comments, call: (platform: 'instagram' | 'facebook', token: string) => Promise<T>) {
    if (comment.platform === 'tiktok') throw new BadRequestException('TikTok comments can only be handled in TikTok for now');
    const inbox = await this.db.forTenant(store.tenantId, async (tx) => {
      const post = await tx.social_posts.findUniqueOrThrow({ where: { id: comment.post_id }, include: { inboxes: true } });
      return post.inboxes;
    });
    if (!inbox || inbox.connection_status !== 'connected') throw new BadRequestException('Connect this Instagram / Facebook account again (Settings → Inboxes)');
    const { page_access_token } = decryptSecrets<{ page_access_token?: string }>(inbox.secrets_encrypted);
    if (!page_access_token) throw new BadRequestException('This inbox has no page access token');
    try {
      return await call(comment.platform as 'instagram' | 'facebook', page_access_token);
    } catch (e) {
      this.log.warn(`${comment.platform} comment ${comment.external_id}: ${e}`);
      throw new BadRequestException(`${comment.platform === 'instagram' ? 'Instagram' : 'Facebook'}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // The comment's history (Settings → Audit logs shows these too)
  private writeAudit(tx: Tx, store: StoreContext, commentId: string, action: string, summary: string) {
    return tx.audit_logs.create({
      data: {
        tenant_id: store.tenantId,
        actor_name: store.name,
        action,
        entity_type: 'comment',
        entity_id: commentId,
        changes: { summary, member_id: store.memberId, role: store.role },
      },
    });
  }
}

// ---------- shapes for the page ----------

function toComment(c: CommentRow) {
  return {
    id: c.id,
    platform: c.platform,
    postId: c.post_id,
    author: { handle: c.author_handle, name: c.author_name ?? c.author_handle, avatarUrl: c.author_avatar_url ?? undefined },
    body: c.body,
    status: c.status,
    ai: c.ai_intent
      ? { intent: c.ai_intent, sentiment: c.ai_sentiment, confidence: c.ai_confidence ?? 0, action: c.ai_action, ruleId: c.ai_rule_id, reason: c.ai_reason ?? '', replyText: c.ai_reply_text ?? undefined }
      : NOT_CHECKED,
    assigneeId: c.assignee_member_id,
    thread: c.social_comment_replies.map((r) => ({ id: r.id, author: r.author_name, kind: r.author_kind, body: r.body, createdAt: r.created_at })),
    notes: c.social_comment_notes.map((n) => ({ id: n.id, authorId: n.author_member_id ?? '', authorName: n.tenant_members?.users.name ?? 'Someone', body: n.body, createdAt: n.created_at })),
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    resolvedAt: c.resolved_at,
  };
}

function toPost(p: social_posts) {
  return {
    id: p.id,
    platform: p.platform,
    caption: p.caption ?? '',
    thumbnailUrl: p.thumbnail_url ?? '',
    campaign: p.campaign ?? '',
    url: p.permalink ?? '',
    publishedAt: p.published_at ?? p.created_at,
  };
}

/**
 * The new comments in a Meta webhook body:
 *   Instagram (object "instagram"): changes[].field "comments" → { id, text, from: { id, username }, media: { id } }
 *   Facebook page (object "page"):  changes[].field "feed", item "comment", verb "add" → { comment_id, post_id, message, from: { id, name } }
 */
export function commentsInWebhook(body: any): IncomingComment[] {
  const found: IncomingComment[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      if (body.object === 'instagram' && change.field === 'comments' && v.id && v.media?.id) {
        found.push({ platform: 'instagram', accountId: String(entry.id), commentId: v.id, postId: v.media.id, text: v.text ?? '', author: { id: String(v.from?.id ?? ''), handle: v.from?.username ?? 'instagram_user' } });
      }
      if (body.object === 'page' && change.field === 'feed' && v.item === 'comment' && v.verb === 'add') {
        const name = v.from?.name ?? 'Facebook user';
        found.push({ platform: 'facebook', accountId: String(entry.id), commentId: v.comment_id, postId: v.post_id, text: v.message ?? '', author: { id: String(v.from?.id ?? ''), handle: name, name } });
      }
    }
  }
  return found;
}
