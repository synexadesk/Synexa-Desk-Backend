import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService } from '../../database/database.service';
import { EmailLinksService } from '../auth/email-links.service';
import { InviteAgentDto, UpdateAgentDto, UpdateMyStatusDto } from './agents.dto';

// What the API shows for an agent: their store settings + who they are
const AGENT_VIEW = {
  id: true, role: true, custom_role_id: true, availability: true, accepts_new_tickets: true,
  invitation_accepted_at: true, created_at: true,
  users: { select: { id: true, name: true, display_name: true, email: true, avatar_url: true } },
} as const;

// Settings → Agents (an agent = a user working in this store)
@Injectable()
export class AgentsService {
  private readonly log = new Logger('Agents');

  constructor(
    private readonly db: DatabaseService,
    private readonly links: EmailLinksService,
  ) {}

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.tenant_members.findMany({ select: AGENT_VIEW, orderBy: { created_at: 'asc' } }),
    );
  }

  // The person may already have a login (e.g. works in another store): then only add them to this store
  async invite(store: StoreContext, dto: InviteAgentDto) {
    const user =
      (await this.db.users.findUnique({ where: { email: dto.email } })) ??
      (await this.db.users.create({ data: { email: dto.email, name: dto.name } })); // no password until they accept

    const { role, custom_role_id } = roleFields(dto);
    const agent = await this.db.forTenant(store.tenantId, async (tx) => {
      await mustBeInStore('custom role', [custom_role_id], (ids) => tx.custom_roles.count({ where: { id: { in: ids } } }));
      return tx.tenant_members.create({
        data: { tenant_id: store.tenantId, user_id: user.id, role: role ?? 'agent', custom_role_id, invited_by: store.memberId },
        select: AGENT_VIEW,
      });
    });
    // The email with the "accept invite" link (a failed email doesn't undo the invite: "Resend invite" exists)
    const emailSent = await this.links
      .sendInvite({ userId: user.id, tenantId: store.tenantId, inviterName: store.name })
      .then(() => true)
      .catch((e) => (this.log.warn(`Invite email to ${dto.email}: ${e}`), false));
    return { ...agent, invite_email_sent: emailSent };
  }

  /** Settings → Agents → "Resend invite" (only while the invite is not accepted) */
  async resendInvite(store: StoreContext, id: string) {
    const agent = await this.db.forTenant(store.tenantId, (tx) => tx.tenant_members.findUniqueOrThrow({ where: { id } }));
    if (agent.invitation_accepted_at) throw new BadRequestException('This agent already accepted the invite');
    await this.links.sendInvite({ userId: agent.user_id, tenantId: store.tenantId, inviterName: store.name });
    return { ok: true };
  }

  update(store: StoreContext, id: string, dto: UpdateAgentDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await mustBeInStore('custom role', [dto.custom_role_id], (ids) => tx.custom_roles.count({ where: { id: { in: ids } } }));
      return tx.tenant_members.update({ where: { id }, data: { ...dto, ...roleFields(dto) }, select: AGENT_VIEW });
    });
  }

  updateMe(store: StoreContext, dto: UpdateMyStatusDto) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.tenant_members.update({ where: { id: store.memberId }, data: dto, select: AGENT_VIEW }),
    );
  }

  async remove(store: StoreContext, id: string) {
    if (id === store.memberId) throw new BadRequestException("You can't remove yourself");
    await this.db.forTenant(store.tenantId, (tx) => tx.tenant_members.delete({ where: { id } }));
    return { ok: true };
  }
}

/** A custom role is only for agents: an administrator never has one, and picking a custom role makes the person an agent */
function roleFields(dto: { role?: StoreContext['role']; custom_role_id?: string | null }) {
  if (dto.role === 'administrator') return { role: dto.role, custom_role_id: null };
  if (dto.custom_role_id) return { role: 'agent' as const, custom_role_id: dto.custom_role_id };
  return { role: dto.role, custom_role_id: dto.custom_role_id };
}
