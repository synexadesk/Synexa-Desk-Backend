import { Tx } from '../../database/database.service';

export type SummaryRange = 'this_week' | 'last_week' | 'last_7_days' | 'this_month' | 'last_month';

export function resolveSummaryRange(range: SummaryRange = 'last_7_days'): { start: Date; end: Date } {
  const now = new Date();
  const end = new Date(now);
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  if (range === 'this_week') {
    const day = (now.getUTCDay() + 6) % 7; // Monday = 0
    return { start: new Date(startOfToday.getTime() - day * 86_400_000), end };
  }
  if (range === 'last_week') {
    const day = (now.getUTCDay() + 6) % 7;
    const thisMonday = new Date(startOfToday.getTime() - day * 86_400_000);
    return { start: new Date(thisMonday.getTime() - 7 * 86_400_000), end: thisMonday };
  }
  if (range === 'this_month') {
    return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end };
  }
  if (range === 'last_month') {
    return {
      start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)),
      end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    };
  }
  return { start: new Date(startOfToday.getTime() - 6 * 86_400_000), end };
}

export async function buildCaptainSummary(
  tx: Tx,
  options: { assistantId?: string; range?: SummaryRange; monthlyBudget: number },
) {
  const { start, end } = resolveSummaryRange(options.range);
  const assistantFilter = options.assistantId ? { assistant_id: options.assistantId } : {};

  const runs = await tx.captain_runs.findMany({
    where: { ...assistantFilter, created_at: { gte: start, lt: end } },
    select: {
      ticket_id: true,
      outcome: true,
      input_tokens: true,
      output_tokens: true,
      error: true,
      created_at: true,
    },
  });

  const outcomes = { replied: 0, drafted: 0, handed_off: 0, resolved: 0, error: 0 };
  const handledTickets = new Set<string>();
  const resolvedTickets = new Set<string>();
  const handedOffTickets = new Set<string>();
  let rangeInputTokens = 0;
  let rangeOutputTokens = 0;

  for (const run of runs) {
    if (run.outcome in outcomes) {
      outcomes[run.outcome as keyof typeof outcomes] += 1;
    }
    if (run.ticket_id) {
      handledTickets.add(run.ticket_id);
      if (run.outcome === 'resolved') resolvedTickets.add(run.ticket_id);
      if (run.outcome === 'handed_off') handedOffTickets.add(run.ticket_id);
    }
    rangeInputTokens += run.input_tokens;
    rangeOutputTokens += run.output_tokens;
  }

  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const monthAgg = await tx.captain_runs.aggregate({
    where: { created_at: { gte: monthStart } },
    _sum: { input_tokens: true, output_tokens: true },
  });
  const monthInput = monthAgg._sum.input_tokens ?? 0;
  const monthOutput = monthAgg._sum.output_tokens ?? 0;
  const monthTotal = monthInput + monthOutput;

  const [approvedFaqs, pendingFaqs, documents] = await Promise.all([
    tx.captain_faqs.count({ where: { ...assistantFilter, status: 'approved' } }),
    tx.captain_faqs.count({ where: { ...assistantFilter, status: 'pending' } }),
    tx.captain_documents.count({ where: assistantFilter }),
  ]);

  const trend = buildDailyTrend(runs, start, end);
  const handled = handledTickets.size;
  const resolvedByCaptain = resolvedTickets.size;
  const handedOff = handedOffTickets.size;

  return {
    range: options.range ?? 'last_7_days',
    runs: runs.length,
    handled,
    resolved_by_captain: resolvedByCaptain,
    handed_off: handedOff,
    closed_with_team: Math.max(0, handled - resolvedByCaptain - handedOff),
    outcomes,
    tokens: {
      range_input: rangeInputTokens,
      range_output: rangeOutputTokens,
      range_total: rangeInputTokens + rangeOutputTokens,
      month_input: monthInput,
      month_output: monthOutput,
      month_total: monthTotal,
      budget: options.monthlyBudget,
      remaining: options.monthlyBudget > 0 ? Math.max(0, options.monthlyBudget - monthTotal) : null,
    },
    knowledge: {
      approved_faqs: approvedFaqs,
      pending_faqs: pendingFaqs,
      documents,
    },
    trend,
  };
}

function buildDailyTrend(
  runs: { ticket_id: string | null; outcome: string; created_at: Date }[],
  start: Date,
  end: Date,
) {
  const days = new Map<string, { handled: Set<string>; resolved: Set<string> }>();
  const dayMs = 86_400_000;
  const maxDays = 14;
  const spanDays = Math.min(maxDays, Math.max(1, Math.ceil((end.getTime() - start.getTime()) / dayMs)));
  const cursorStart = new Date(end.getTime() - spanDays * dayMs);

  for (let i = 0; i < spanDays; i++) {
    const d = new Date(cursorStart.getTime() + (i + 1) * dayMs).toISOString().slice(0, 10);
    days.set(d, { handled: new Set(), resolved: new Set() });
  }

  for (const run of runs) {
    const key = run.created_at.toISOString().slice(0, 10);
    const bucket = days.get(key);
    if (!bucket || !run.ticket_id) continue;
    bucket.handled.add(run.ticket_id);
    if (run.outcome === 'resolved') bucket.resolved.add(run.ticket_id);
  }

  return [...days.entries()].map(([date, bucket]) => ({
    label: date.slice(5),
    handled: bucket.handled.size,
    resolved: bucket.resolved.size,
  }));
}
