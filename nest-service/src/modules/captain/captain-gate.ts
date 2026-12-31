import { captain_assistants, contacts, inbox_business_hours, inboxes, tenants, tickets } from '@prisma/client';
import { isOpenAt } from '../../common/business-hours';
import { Tx } from '../../database/database.service';

export const CUSTOMER_BURST_WINDOW_MINUTES = 5;
export const CUSTOMER_BURST_MAX_MESSAGES = 10;
// v2: the safety line instead of the burst rule: at most 30 AI runs an hour for one customer (then the AI is muted on the chat)
export const CUSTOMER_RUNS_PER_HOUR = 30;

export interface GateResult {
  allowed: boolean;
  reason?: string;
}

interface AudienceCondition {
  attribute?: string;
  operator?: string;
  value?: string;
}

/** Sums tokens used by this store's Captain runs during the current calendar month (UTC). */
export async function monthlyTokenUsage(tx: Tx, tenantId: string): Promise<number> {
  // A per-assistant budget column on captain_assistants can replace this global limit later.
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const agg = await tx.captain_runs.aggregate({
    where: { tenant_id: tenantId, created_at: { gte: monthStart } },
    _sum: { input_tokens: true, output_tokens: true },
  });
  return (agg._sum.input_tokens ?? 0) + (agg._sum.output_tokens ?? 0);
}

function conditionMatches(
  cond: AudienceCondition,
  contact: contacts | null,
  ticket: tickets,
  inbox: inboxes,
  labels: string[],
): boolean {
  const attr = (cond.attribute ?? '').toLowerCase();
  const op = (cond.operator ?? 'equals').toLowerCase();
  const target = String(cond.value ?? '').toLowerCase();

  let actual = '';
  if (attr === 'channel') actual = inbox.channel_type.toLowerCase();
  else if (attr === 'email') actual = (contact?.email ?? '').toLowerCase();
  else if (attr === 'city') actual = (contact?.city ?? '').toLowerCase();
  else if (attr === 'country') actual = (contact?.country ?? '').toLowerCase();
  else if (attr === 'label') {
    const hasLabel = labels.some((l) => l.toLowerCase() === target);
    return op === 'not_equals' ? !hasLabel : hasLabel;
  } else if (attr === 'status') actual = ticket.status.toLowerCase();

  if (op === 'contains') return actual.includes(target);
  if (op === 'not_equals') return actual !== target;
  return actual === target;
}

function audienceMatches(
  assistant: captain_assistants,
  contact: contacts | null,
  ticket: tickets,
  inbox: inboxes,
  labels: string[],
): boolean {
  if (assistant.audience_mode !== 'specific') return true;
  const conditions = Array.isArray(assistant.audience_conditions)
    ? (assistant.audience_conditions as AudienceCondition[])
    : [];
  if (!conditions.length) return true;

  const check = (c: AudienceCondition) => conditionMatches(c, contact, ticket, inbox, labels);
  return assistant.audience_match === 'any' ? conditions.some(check) : conditions.every(check);
}

function scheduleMatches(assistant: captain_assistants, inbox: inboxes & { inbox_business_hours: inbox_business_hours[] }): boolean {
  if (assistant.schedule === 'always') return true;
  const open = isOpenAt(inbox, new Date());
  return assistant.schedule === 'business_hours' ? open : !open;
}

export async function evaluateCaptainGate(
  tx: Tx,
  params: {
    tenant: tenants;
    inbox: inboxes & { inbox_business_hours: inbox_business_hours[] };
    ticket: tickets;
    contact: contacts | null;
    assistant: captain_assistants | null;
    labels: string[];
    monthlyBudget: number;
    pipeline?: string; // v2 uses the runs-per-hour safety line instead of the burst rule
  },
): Promise<GateResult> {
  const { tenant, inbox, ticket, contact, assistant, labels, monthlyBudget } = params;

  if (!tenant.features.includes('captain')) return { allowed: false, reason: 'captain_feature_disabled' };
  if (!inbox.assistant_id || !assistant) return { allowed: false, reason: 'no_assistant' };
  // v2: three suspicious messages turned the AI off for this chat; only an admin turns it on again (also not by Retry)
  if (((ticket.custom_attributes ?? {}) as Record<string, unknown>).ai_blocked) return { allowed: false, reason: 'ai_blocked' };
  if (!ticket.assigned_to_ai || ticket.assignee_member_id) return { allowed: false, reason: 'ticket_with_agent' };
  if (contact?.blocked) return { allowed: false, reason: 'contact_blocked' };
  if (!audienceMatches(assistant, contact, ticket, inbox, labels)) return { allowed: false, reason: 'audience_mismatch' };
  if (!scheduleMatches(assistant, inbox)) return { allowed: false, reason: 'outside_schedule' };

  if (monthlyBudget > 0) {
    const usedTokens = await monthlyTokenUsage(tx, tenant.id);
    if (usedTokens >= monthlyBudget) return { allowed: false, reason: 'budget_exceeded' };
  }

  if (contact && params.pipeline === 'v2') {
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const runs = await tx.captain_runs.count({ where: { created_at: { gte: hourAgo }, tickets: { contact_id: contact.id } } });
    if (runs >= CUSTOMER_RUNS_PER_HOUR) return { allowed: false, reason: 'customer_rate_limit' };
  } else if (contact) {
    const windowStart = new Date(Date.now() - CUSTOMER_BURST_WINDOW_MINUTES * 60_000);
    const recentCount = await tx.messages.count({
      where: {
        kind: 'incoming',
        sender_type: 'contact',
        sender_contact_id: contact.id,
        created_at: { gte: windowStart },
      },
    });
    if (recentCount > CUSTOMER_BURST_MAX_MESSAGES) return { allowed: false, reason: 'customer_rate_limit' };
  }

  return { allowed: true };
}
