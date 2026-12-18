import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { DatabaseService, Tx } from '../../database/database.service';
import { BreakdownQuery, RangeQuery, SeriesQuery } from './reports.dto';

// Times are in minutes; Postgres gives counts as bigint and averages as decimals
const num = (value: unknown) => (value == null ? 0 : Number(value));
const minutes = (value: unknown) => (value == null ? null : Math.round(Number(value)));

// "this column's day, in the store's time zone, is between from and to" (column names come from this file only)
const inRange = (column: string, tz: string, q: RangeQuery) =>
  Prisma.sql`(${Prisma.raw(column)} AT TIME ZONE ${tz})::date BETWEEN ${q.from}::date AND ${q.to}::date`;

/**
 * Reports: numbers about tickets, messages, agents, CSAT and SLA, counted in the database.
 * Who may see them: administrators, and agents whose custom role has "See reports".
 */
@Injectable()
export class ReportsService {
  constructor(private readonly db: DatabaseService) {}

  /** Reports → Overview: right now (not limited to a date range) */
  overview(store: StoreContext) {
    mustSeeReports(store);
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tz = await timezone(tx, store);
      const active = { status: { in: ['new', 'open'] } };
      const agents = await tx.tenant_members.findMany({
        where: { invitation_accepted_at: { not: null } },
        select: { id: true, availability: true, users: { select: { name: true } } },
      });
      const openPerAgent = await tx.tickets.groupBy({ by: ['assignee_member_id'], where: { ...active, assignee_member_id: { not: null } }, _count: true });
      // New tickets by weekday (0 = Sunday) and hour, last 7 days
      const heatmap = await tx.$queryRaw<{ weekday: number; hour: number; tickets: bigint }[]>`
        SELECT extract(dow FROM created_at AT TIME ZONE ${tz})::int AS weekday, extract(hour FROM created_at AT TIME ZONE ${tz})::int AS hour, count(*) AS tickets
        FROM tickets WHERE created_at > now() - interval '7 days' GROUP BY 1, 2`;

      return {
        open: await tx.tickets.count({ where: active }),
        unattended: await tx.tickets.count({ where: { ...active, waiting_since: { not: null } } }),
        unassigned: await tx.tickets.count({ where: { ...active, assignee_member_id: null, assigned_to_ai: false } }),
        pending: await tx.tickets.count({ where: { status: 'pending' } }),
        agents: {
          online: agents.filter((a) => a.availability === 'online').length,
          busy: agents.filter((a) => a.availability === 'busy').length,
          offline: agents.filter((a) => a.availability === 'offline').length,
          total: agents.length,
        },
        open_per_agent: openPerAgent
          .map((row) => ({ name: agents.find((a) => a.id === row.assignee_member_id)?.users.name ?? 'Former agent', tickets: row._count }))
          .sort((a, b) => b.tickets - a.tickets),
        open_with_ai: await tx.tickets.count({ where: { ...active, assigned_to_ai: true } }),
        heatmap: heatmap.map((h) => ({ weekday: h.weekday, hour: h.hour, tickets: num(h.tickets) })),
      };
    });
  }

  /**
   * Reports → Conversations: per day / week / month in the range
   *   tickets (new), incoming + outgoing messages, solved, average first response and resolution time (minutes)
   */
  series(store: StoreContext, q: SeriesQuery) {
    mustSeeReports(store);
    const group = q.group_by ?? 'day';
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tz = await timezone(tx, store);
      const bucketOf = (column: string) => Prisma.sql`to_char(date_trunc(${group}::text, ${Prisma.raw(column)} AT TIME ZONE ${tz}), 'YYYY-MM-DD')`;

      const buckets = await tx.$queryRaw<{ bucket: string }[]>`
        SELECT to_char(b, 'YYYY-MM-DD') AS bucket
        FROM generate_series(date_trunc(${group}::text, ${q.from}::date), date_trunc(${group}::text, ${q.to}::date), ('1 ' || ${group}::text)::interval) b`;
      const created = await tx.$queryRaw<{ bucket: string; tickets: bigint; replied: bigint; first_response: unknown }[]>`
        SELECT ${bucketOf('created_at')} AS bucket, count(*) AS tickets, count(first_replied_at) AS replied,
               avg(extract(epoch FROM first_replied_at - created_at)) / 60 AS first_response
        FROM tickets WHERE ${inRange('created_at', tz, q)} GROUP BY 1`;
      const solved = await tx.$queryRaw<{ bucket: string; resolved: bigint; resolution_time: unknown }[]>`
        SELECT ${bucketOf('solved_at')} AS bucket, count(*) AS resolved, avg(extract(epoch FROM solved_at - created_at)) / 60 AS resolution_time
        FROM tickets WHERE solved_at IS NOT NULL AND ${inRange('solved_at', tz, q)} GROUP BY 1`;
      // Outgoing = what agents (or Captain) sent; OmniDesk's own messages (CSAT link, auto-resolve) don't count
      const messages = await tx.$queryRaw<{ bucket: string; incoming: bigint; outgoing: bigint }[]>`
        SELECT ${bucketOf('created_at')} AS bucket,
               count(*) FILTER (WHERE kind = 'incoming') AS incoming,
               count(*) FILTER (WHERE kind = 'outgoing' AND sender_type IN ('member', 'assistant')) AS outgoing
        FROM messages WHERE kind IN ('incoming', 'outgoing') AND ${inRange('created_at', tz, q)} GROUP BY 1`;

      const series = buckets.map(({ bucket }) => {
        const c = created.find((r) => r.bucket === bucket);
        const s = solved.find((r) => r.bucket === bucket);
        const m = messages.find((r) => r.bucket === bucket);
        return {
          bucket,
          tickets: num(c?.tickets),
          incoming: num(m?.incoming),
          outgoing: num(m?.outgoing),
          resolved: num(s?.resolved),
          first_response: minutes(c?.first_response),
          resolution_time: minutes(s?.resolution_time),
        };
      });

      // Averages over the whole range, weighted by how many tickets each period had
      const weighted = (rows: { weight: number; value: unknown }[]) => {
        const total = rows.reduce((sum, r) => sum + r.weight, 0);
        return total ? Math.round(rows.reduce((sum, r) => sum + r.weight * Number(r.value ?? 0), 0) / total) : null;
      };
      const sum = (key: 'tickets' | 'incoming' | 'outgoing' | 'resolved') => series.reduce((total, p) => total + p[key], 0);
      return {
        totals: {
          tickets: sum('tickets'),
          incoming: sum('incoming'),
          outgoing: sum('outgoing'),
          resolved: sum('resolved'),
          first_response: weighted(created.map((r) => ({ weight: num(r.replied), value: r.first_response }))),
          resolution_time: weighted(solved.map((r) => ({ weight: num(r.resolved), value: r.resolution_time }))),
        },
        series,
      };
    });
  }

  /** Reports → Agents / Labels / Inbox / Team: one row each, for tickets in the range */
  breakdown(store: StoreContext, q: BreakdownQuery) {
    mustSeeReports(store);
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tz = await timezone(tx, store);
      // Tickets that started or were solved in the range
      const tickets = await tx.$queryRaw<
        { assignee_member_id: string | null; inbox_id: string; team_id: string | null; label_ids: string[]; is_new: boolean; is_solved: boolean; first_response: unknown; resolution_time: unknown }[]
      >`
        SELECT t.assignee_member_id, t.inbox_id, t.team_id,
               array(SELECT label_id::text FROM ticket_labels WHERE ticket_id = t.id) AS label_ids,
               ${inRange('t.created_at', tz, q)} AS is_new,
               (t.solved_at IS NOT NULL AND ${inRange('t.solved_at', tz, q)}) AS is_solved,
               extract(epoch FROM t.first_replied_at - t.created_at) / 60 AS first_response,
               extract(epoch FROM t.solved_at - t.created_at) / 60 AS resolution_time
        FROM tickets t
        WHERE ${inRange('t.created_at', tz, q)} OR (t.solved_at IS NOT NULL AND ${inRange('t.solved_at', tz, q)})`;

      const groups = await groupsFor(tx, q.by);
      const belongsTo: Record<BreakdownQuery['by'], (t: (typeof tickets)[number], id: string) => boolean> = {
        agent: (t, id) => t.assignee_member_id === id,
        inbox: (t, id) => t.inbox_id === id,
        team: (t, id) => t.team_id === id,
        label: (t, id) => t.label_ids.includes(id),
      };
      const average = (values: unknown[]) => {
        const known = values.filter((v) => v != null).map(Number);
        return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
      };

      return groups.map((group) => {
        const mine = tickets.filter((t) => belongsTo[q.by](t, group.id));
        const started = mine.filter((t) => t.is_new);
        const solvedHere = mine.filter((t) => t.is_solved);
        return {
          id: group.id,
          name: group.name,
          tickets: started.length,
          resolved: solvedHere.length,
          first_response: average(started.map((t) => t.first_response)),
          resolution_time: average(solvedHere.map((t) => t.resolution_time)),
        };
      });
    });
  }

  /** Reports → CSAT: the answers to "How did we do?" in the range */
  /**
   * Reports → KPIs: 15 numbers for a date range (11 operations + 4 for the Head of CS).
   * Spam and non-support-related tickets are never counted. "Business hours" are not applied yet.
   * Not included: production / delivery on-time and cancellation / refund rate (they need the Shopify orders).
   */
  kpis(store: StoreContext, q: RangeQuery) {
    mustSeeReports(store);
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tz = await timezone(tx, store);
      const notSorted = Prisma.sql`NOT EXISTS (SELECT 1 FROM ticket_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.ticket_id = t.id AND l.title IN ('spam', 'non-support-related'))`;

      // One row for the tickets created in the range
      const [row] = await tx.$queryRaw<Record<string, unknown>[]>`
        WITH per AS (
          SELECT t.id, t.created_at, t.first_replied_at, t.solved_at, t.contact_id,
            (SELECT min(m.created_at) FROM messages m WHERE m.ticket_id = t.id AND m.kind = 'outgoing' AND m.sender_type = 'assistant') AS ai_first,
            EXISTS (SELECT 1 FROM messages m WHERE m.ticket_id = t.id AND m.kind = 'outgoing' AND m.sender_type = 'member') AS human_replied,
            EXISTS (SELECT 1 FROM sla_events e WHERE e.ticket_id = t.id AND e.missed_at IS NOT NULL) AS sla_missed,
            (t.contact_id IS NOT NULL AND EXISTS (SELECT 1 FROM tickets o WHERE o.contact_id = t.contact_id AND o.created_at < t.created_at)) AS repeat_contact,
            ARRAY(SELECT l.title FROM ticket_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.ticket_id = t.id) AS labels
          FROM tickets t
          WHERE ${inRange('t.created_at', tz, q)} AND ${notSorted}
        )
        SELECT count(*) AS created,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - created_at) / 60) FILTER (WHERE first_replied_at IS NOT NULL) AS first_response,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ai_first - created_at) / 60) FILTER (WHERE ai_first IS NOT NULL) AS ai_first_response,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM solved_at - created_at) / 60) FILTER (WHERE solved_at IS NOT NULL) AS resolution,
          count(*) FILTER (WHERE sla_missed) AS sla_missed,
          count(*) FILTER (WHERE repeat_contact) AS repeat_contacts,
          count(*) FILTER (WHERE contact_id IS NOT NULL) AS with_contact,
          count(*) FILTER (WHERE solved_at IS NOT NULL) AS solved_of_created,
          count(*) FILTER (WHERE solved_at IS NOT NULL AND ai_first IS NOT NULL AND NOT human_replied) AS solved_by_ai,
          count(*) FILTER (WHERE 'escalated' = ANY(labels)) AS escalated,
          count(*) FILTER (WHERE 'ai-audit-ok' = ANY(labels)) AS audit_ok,
          count(*) FILTER (WHERE 'ai-audit-wrong' = ANY(labels)) AS audit_wrong,
          count(*) FILTER (WHERE 'missed-escalation' = ANY(labels)) AS missed_escalation,
          count(*) FILTER (WHERE 'artelo-defect' = ANY(labels)) AS artelo_defect,
          count(*) FILTER (WHERE 'illustration-replacement' = ANY(labels)) AS illustration_replacement
        FROM per`;
      const [solved] = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM tickets t WHERE ${inRange('t.solved_at', tz, q)} AND ${notSorted}`;
      const [backlog] = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM tickets t WHERE t.status NOT IN ('solved', 'closed') AND ${notSorted}`;
      const [csat] = await tx.$queryRaw<{ average: unknown }[]>`SELECT avg(rating) AS average FROM csat_responses WHERE ${inRange('created_at', tz, q)}`;

      const percent = (part: unknown, whole: unknown) => (num(whole) ? Math.round((num(part) / num(whole)) * 100) : null);
      const audited = num(row.audit_ok) + num(row.audit_wrong);
      return {
        operations: [
          { key: 'new_tickets', label: 'New tickets', value: num(row.created), unit: 'count', note: 'Created in the period' },
          { key: 'solved_tickets', label: 'Solved tickets', value: num(solved?.n), unit: 'count', note: 'Solved in the period' },
          { key: 'first_response', label: 'First response time', value: minutes(row.first_response), unit: 'minutes', note: 'Median, AI or person' },
          { key: 'ai_first_response', label: 'AI first response time', value: minutes(row.ai_first_response), unit: 'minutes', note: 'Median, tickets the AI answered' },
          { key: 'resolution', label: 'Resolution time', value: minutes(row.resolution), unit: 'minutes', note: 'Median, solved tickets' },
          { key: 'sla_missed', label: 'Outside SLA', value: num(row.sla_missed), unit: 'count', note: 'Tickets that missed an SLA target' },
          { key: 'repeat_contact', label: 'Repeat contact', value: percent(row.repeat_contacts, row.with_contact), unit: 'percent', note: 'Customers who wrote before' },
          { key: 'ai_resolution', label: 'AI resolution', value: percent(row.solved_by_ai, row.solved_of_created), unit: 'percent', note: 'Solved with no person replying' },
          { key: 'handoff', label: 'Handed to the team', value: percent(row.escalated, row.created), unit: 'percent', note: 'Tickets with the label escalated' },
          { key: 'backlog', label: 'Open backlog now', value: num(backlog?.n), unit: 'count', note: 'Not solved yet (today)' },
          { key: 'csat', label: 'CSAT average', value: csat?.average == null ? null : Math.round(Number(csat.average) * 10) / 10, unit: 'rating', note: 'Answers in the period (1 to 5)' },
        ],
        head_of_cs: [
          { key: 'ai_accuracy', label: 'AI accuracy', value: percent(row.audit_ok, audited), unit: 'percent', note: `${num(row.audit_ok)} ok · ${num(row.audit_wrong)} wrong (labels ai-audit-ok / ai-audit-wrong)` },
          { key: 'missed_escalation', label: 'Missed escalations', value: num(row.missed_escalation), unit: 'count', note: 'Label missed-escalation' },
          { key: 'artelo_defect', label: 'Artelo defects', value: num(row.artelo_defect), unit: 'count', note: 'Label artelo-defect' },
          { key: 'illustration_replacement', label: 'Illustration replacements', value: num(row.illustration_replacement), unit: 'count', note: 'Label illustration-replacement' },
        ],
      };
    });
  }

  csat(store: StoreContext, q: RangeQuery) {
    mustSeeReports(store);
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tz = await timezone(tx, store);
      const answers = await tx.$queryRaw<
        { ticket_id: string; ticket_number: number; contact_name: string | null; agent_id: string | null; agent_name: string | null; rating: number; comment: string | null; created_at: Date }[]
      >`
        SELECT r.ticket_id, t.number AS ticket_number, c.name AS contact_name, r.member_id AS agent_id, u.name AS agent_name, r.rating, r.comment, r.created_at
        FROM csat_responses r
        JOIN tickets t ON t.id = r.ticket_id
        LEFT JOIN contacts c ON c.id = r.contact_id
        LEFT JOIN tenant_members m ON m.id = r.member_id
        LEFT JOIN users u ON u.id = m.user_id
        WHERE ${inRange('r.created_at', tz, q)}
        ORDER BY r.created_at DESC`;
      const [sent] = await tx.$queryRaw<{ surveys: bigint }[]>`
        SELECT count(*) AS surveys FROM messages WHERE kind = 'outgoing' AND content_attributes->>'type' = 'csat_survey' AND ${inRange('created_at', tz, q)}`;

      const count = answers.length;
      const happy = answers.filter((a) => a.rating >= 4).length;
      const agents = [...new Set(answers.map((a) => a.agent_id))];
      return {
        responses: count,
        surveys_sent: num(sent?.surveys),
        response_rate: num(sent?.surveys) ? Math.round((count / num(sent.surveys)) * 100) : null, // %
        average: count ? Math.round((answers.reduce((s, a) => s + a.rating, 0) / count) * 10) / 10 : null, // 1-5
        satisfaction: count ? Math.round((happy / count) * 100) : null, // % that answered 4 or 5
        ratings: [1, 2, 3, 4, 5].map((rating) => ({ rating, count: answers.filter((a) => a.rating === rating).length })),
        per_agent: agents.map((id) => {
          const theirs = answers.filter((a) => a.agent_id === id);
          return {
            name: theirs[0].agent_name ?? 'No agent',
            responses: theirs.length,
            average: Math.round((theirs.reduce((s, a) => s + a.rating, 0) / theirs.length) * 10) / 10,
          };
        }),
        latest: answers.slice(0, 100),
      };
    });
  }

  /** Reports → SLA: targets that were due in the range, met or missed */
  sla(store: StoreContext, q: RangeQuery) {
    mustSeeReports(store);
    return this.db.forTenant(store.tenantId, async (tx) => {
      const tz = await timezone(tx, store);
      const events = await tx.$queryRaw<
        { policy: string | null; target: string; due_at: Date; met_at: Date | null; missed_at: Date | null; ticket_id: string; ticket_number: number; assignee: string | null }[]
      >`
        SELECT p.name AS policy, e.target, e.due_at, e.met_at, e.missed_at, t.id AS ticket_id, t.number AS ticket_number, u.name AS assignee
        FROM sla_events e
        JOIN tickets t ON t.id = e.ticket_id
        LEFT JOIN sla_policies p ON p.id = e.sla_policy_id
        LEFT JOIN tenant_members m ON m.id = t.assignee_member_id
        LEFT JOIN users u ON u.id = m.user_id
        WHERE ${inRange('e.due_at', tz, q)}
        ORDER BY e.due_at DESC`;

      const hitRate = (list: typeof events) => {
        const met = list.filter((e) => e.met_at).length;
        const missed = list.filter((e) => e.missed_at).length;
        return { met, missed, waiting: list.length - met - missed, hit_rate: met + missed ? Math.round((met / (met + missed)) * 100) : null };
      };
      const policies = [...new Set(events.map((e) => e.policy ?? 'Deleted policy'))];
      return {
        total: events.length,
        ...hitRate(events),
        per_policy: policies.map((name) => ({ name, ...hitRate(events.filter((e) => (e.policy ?? 'Deleted policy') === name)) })),
        per_target: ['first_response', 'next_response', 'resolution'].map((target) => ({ target, ...hitRate(events.filter((e) => e.target === target)) })),
        missed_list: events.filter((e) => e.missed_at).slice(0, 100),
      };
    });
  }
}

// Administrators, and agents whose custom role allows "See reports"
function mustSeeReports(store: StoreContext) {
  if (store.role !== 'administrator' && !store.permissions?.includes('report_manage')) {
    throw new ForbiddenException('Only administrators (or roles with "See reports") can see reports');
  }
}

async function timezone(tx: Tx, store: StoreContext) {
  const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: store.tenantId }, select: { timezone: true } });
  return tenant.timezone;
}

// The rows of a breakdown: every agent, label, inbox or team of the store (also the ones with no tickets)
async function groupsFor(tx: Tx, by: BreakdownQuery['by']) {
  if (by === 'agent') {
    const agents = await tx.tenant_members.findMany({ select: { id: true, users: { select: { name: true } } } });
    return agents.map((a) => ({ id: a.id, name: a.users.name })).sort((a, b) => a.name.localeCompare(b.name));
  }
  if (by === 'label') return (await tx.labels.findMany({ select: { id: true, title: true }, orderBy: { title: 'asc' } })).map((l) => ({ id: l.id, name: l.title }));
  if (by === 'inbox') return tx.inboxes.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
  return tx.teams.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
}
