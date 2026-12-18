import { Injectable, Logger } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { pageArgs, pageResult } from '../../common/pagination';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { notificationEmail } from '../mail/templates';
import { RealtimeService } from '../realtime/realtime.service';
import { NotificationListQuery } from './notifications.dto';

export type NotificationType = 'ticket_created' | 'assigned' | 'mention' | 'new_message' | 'sla_missed' | 'ai_draft';

// Which "Profile settings → Notifications" row decides each type
const SETTING_FOR: Record<NotificationType, string | null> = {
  ticket_created: 'ticket_created',
  assigned: 'ticket_assigned',
  mention: 'mentioned',
  new_message: 'new_message',
  sla_missed: 'sla_breach',
  ai_draft: null,
};

// The email subject: "#1042 · Assigned to you"
const LABEL: Record<NotificationType, string> = {
  ticket_created: 'New ticket',
  assigned: 'Assigned to you',
  mention: 'You were mentioned',
  new_message: 'New message',
  sla_missed: 'SLA missed',
  ai_draft: 'AI draft to review',
};

// Used until someone changes their settings (the same as the frontend shows)
export const DEFAULT_SETTINGS: Record<string, { email: boolean; push: boolean }> = {
  ticket_created: { email: false, push: true },
  ticket_assigned: { email: true, push: true },
  mentioned: { email: true, push: true },
  new_message: { email: false, push: true },
  sla_breach: { email: true, push: true },
};

// What happened (the same for every recipient)
interface NotifyInput {
  tenantId: string;
  type: NotificationType;
  ticket?: { id: string; number: number };
  actor: { memberId?: string; name: string };
  body: string; // what happened, without the actor's name: "Assigned ticket #1042 to you"
}

/**
 * My Inbox: notifications for one agent.
 * notify() is called by the rest of the API ("assigned to you", "mentioned you"…). It follows the person's
 * settings: in the app (+ live on their screen) and/or by email.
 */
@Injectable()
export class NotificationsService {
  private readonly log = new Logger('Notifications');

  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly mail: MailService,
  ) {}

  /** One person. See notifyMany. */
  notify(n: NotifyInput & { recipientMemberId: string }) {
    return this.notifyMany({ ...n, recipientMemberIds: [n.recipientMemberId] });
  }

  /**
   * The same notification for several people (e.g. "new ticket" for everyone on an inbox), in one go:
   * one settings lookup, one insert, one email lookup — however many people there are.
   */
  async notifyMany(n: NotifyInput & { recipientMemberIds: string[] }) {
    const recipients = [...new Set(n.recipientMemberIds)].filter((id) => id !== n.actor.memberId); // never about something you did yourself
    if (recipients.length === 0) return;
    const event = SETTING_FOR[n.type];

    const { created, emails } = await this.db.forTenant(n.tenantId, async (tx) => {
      const saved = event ? await tx.member_notification_settings.findMany({ where: { event, member_id: { in: recipients } } }) : [];
      const settingOf = (memberId: string) => saved.find((s) => s.member_id === memberId) ?? (event ? DEFAULT_SETTINGS[event] : { email: false, push: true });

      const inApp = recipients.filter((id) => settingOf(id).push);
      const byEmail = recipients.filter((id) => settingOf(id).email);
      const created = inApp.length
        ? await tx.notifications.createManyAndReturn({
            data: inApp.map((recipient_member_id) => ({
              tenant_id: n.tenantId,
              recipient_member_id,
              type: n.type,
              ticket_id: n.ticket?.id,
              actor_member_id: n.actor.memberId,
              actor_name: n.actor.name,
              body: n.body,
            })),
          })
        : [];
      const people = byEmail.length ? await tx.tenant_members.findMany({ where: { id: { in: byEmail } }, select: { users: { select: { email: true } } } }) : [];
      return { created, emails: people.map((p) => p.users.email) };
    });

    for (const notification of created) this.realtime.toAgent(notification.recipient_member_id, 'notification.created', notification);
    const subject = n.ticket ? `#${n.ticket.number} · ${LABEL[n.type]}` : LABEL[n.type];
    for (const email of emails) {
      await this.mail.send(notificationEmail(email, { subject, actor: n.actor.name, body: n.body, link: `${env.appUrl}/my-inbox` })).catch((e) => this.log.warn(`Email to ${email}: ${e}`));
    }
  }

  // ---------- My Inbox ----------

  /** My notifications, newest first (snoozed ones come back when their time is up) */
  list(store: StoreContext, q: NotificationListQuery) {
    const now = new Date();
    const mine = { recipient_member_id: store.memberId };
    const where = {
      ...mine,
      OR: [{ snoozed_until: null }, { snoozed_until: { lte: now } }],
      ...(q.status === 'unread' ? { read_at: null } : {}),
    };
    return this.db.forTenant(store.tenantId, async (tx) => {
      const total = await tx.notifications.count({ where });
      const unread = await tx.notifications.count({ where: { ...where, read_at: null } });
      const snoozed = await tx.notifications.count({ where: { ...mine, snoozed_until: { gt: now } } });
      const rows = await tx.notifications.findMany({
        where,
        include: { tickets: { select: { id: true, number: true, subject: true, status: true, inboxes: { select: { channel_type: true } } } } },
        orderBy: { created_at: 'desc' },
        ...pageArgs(q),
      });
      return { ...pageResult(rows, total, q), unread, snoozed };
    });
  }

  setRead(store: StoreContext, id: string, read: boolean) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.notifications.update({ where: { id, recipient_member_id: store.memberId }, data: { read_at: read ? new Date() : null } }),
    );
  }

  async readAll(store: StoreContext) {
    const { count } = await this.db.forTenant(store.tenantId, (tx) =>
      tx.notifications.updateMany({ where: { recipient_member_id: store.memberId, read_at: null }, data: { read_at: new Date() } }),
    );
    return { updated: count };
  }

  snooze(store: StoreContext, id: string, until: string) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.notifications.update({ where: { id, recipient_member_id: store.memberId }, data: { snoozed_until: new Date(until) } }),
    );
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.notifications.delete({ where: { id, recipient_member_id: store.memberId } }));
    return { ok: true };
  }

  async removeRead(store: StoreContext) {
    const { count } = await this.db.forTenant(store.tenantId, (tx) =>
      tx.notifications.deleteMany({ where: { recipient_member_id: store.memberId, read_at: { not: null } } }),
    );
    return { deleted: count };
  }
}
