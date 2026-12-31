import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { captain_assistants, Prisma, tickets } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateOrReject } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { StoreContext } from '../../common/decorators';
import { PlatformConfig } from '../../common/platform-config';
import { TicketEvent, TicketEventName, TicketEvents } from '../../common/ticket-events';
import { UUID_PATTERN } from '../../common/values';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { mustSeeTicket } from '../tickets/ticket-scope';
import { FileStorage } from '../../common/file-storage';
import { addActivity } from '../tickets/ticket-helpers';
import { TICKET_VIEW } from '../tickets/tickets.service';
import { RealtimeService } from '../realtime/realtime.service';
import { buildCaptainContext, buildCaptainContextV2, maskSensitiveText, trimMessageText, V2_HISTORY_MESSAGES } from './captain-context';
import { evaluateCaptainGate, monthlyTokenUsage } from './captain-gate';
import { CaptainResultHandler } from './captain-result';
import { buildCaptainSummary } from './captain-summary';
import { AiReplyResponseDto, CaptainRunQueryDto, CaptainSummaryQueryDto, PlaygroundDto } from './captain.dto';
import { EmailTriage } from './email-triage';
import { TicketPriority } from './ticket-priority';

export const AI_REPLY_TIMEOUT_MS = 30_000;
const MAX_ERROR_CHARS = 300;
const NO_TICKET_ID = '00000000-0000-0000-0000-000000000000';

/**
 * What one AI run came to: an outcome (replied, drafted, handed_off, resolved, error), 'blocked' with the gate's reason, or 'skipped'.
 * sorted: the AI's answer carried a priority (and label) for the ticket, so the message needs no other sorting.
 */
type RunResult = { outcome: string; reason?: string; sorted?: boolean };

/** Why the AI can't answer a chat (the gate), in words for the Retry button */
const BLOCKED_REASONS: Record<string, string> = {
  captain_feature_disabled: 'the AI is not part of this plan',
  no_assistant: 'no AI assistant is connected to this inbox',
  contact_blocked: 'this customer is blocked',
  audience_mismatch: "this chat is outside the AI assistant's audience",
  outside_schedule: 'the AI assistant is set to work at other times',
  budget_exceeded: 'the monthly AI budget is used up',
  customer_rate_limit: 'the customer sent too many messages in a short time',
  ai_blocked: 'an admin must turn the AI back on for this chat (it was turned off after suspicious messages)',
};

const SWEEP_LOOKBACK_MS = 15 * 60_000; // after a restart: customer messages of the last 15 minutes the AI never answered
const ATTACHMENT_WAIT_MS = 6_000; // v2: a run waits at most this long for the AI to read a new image or PDF
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const SUMMARY_TIMEOUT_MS = 20_000;
const SUMMARY_EVERY = 2; // the chat summary is made again once 2 more messages left the last-5 window

/**
 * "Where is my order?" answers (the AI used the find_order tool) follow their own switch:
 * 'auto' sends the answer at once, 'review' makes it a draft first. Other answers keep the assistant's normal review setting.
 * Answers that were handed off, resolved, failed the output check, or are empty are never changed.
 */
export function withOrderStatusMode(result: AiReplyResponseDto, mode: string): AiReplyResponseDto {
  const usedOrderTool = result.tools_used.some((t) => t.name === 'find_order' && t.ok);
  if (!usedOrderTool || !result.text.trim()) return result;
  if (result.outcome !== 'replied' && result.outcome !== 'drafted') return result;
  if (result.guard?.output && result.guard.output !== 'ok') return result;
  const outcome = mode === 'auto' ? 'replied' : 'drafted';
  return result.outcome === outcome ? result : ({ ...result, outcome } as AiReplyResponseDto);
}

@Injectable()
export class CaptainService implements OnModuleInit {
  private readonly log = new Logger('Captain');
  private readonly running = new Set<Promise<void>>(); // AI runs that are still going
  // v2: the 2.5 s wait per chat, one run per chat at a time, and a follow-up run for messages that came in during a run
  private readonly waits = new Map<string, { timer: NodeJS.Timeout; done: () => void }>();
  private readonly busyTickets = new Set<string>();
  private readonly pendingAfterRun = new Map<string, { tenantId: string; messageId: string }>();

  constructor(
    private readonly db: DatabaseService,
    private readonly events: TicketEvents,
    private readonly config: PlatformConfig,
    private readonly results: CaptainResultHandler,
    private readonly triage: EmailTriage,
    private readonly priority: TicketPriority,
    private readonly storage: FileStorage,
    private readonly realtime: RealtimeService,
  ) {}

  private get v2(): boolean {
    return env.captainPipeline === 'v2';
  }

  onModuleInit() {
    this.events.listen((name, event) => this.onTicketEvent(name, event));
    // v2: the wait lives in memory, so after a restart the AI answers what it missed
    if (this.v2 && env.aiServiceUrl && env.serviceToken && process.env.NODE_ENV !== 'test') {
      setTimeout(() => this.sweep().catch((e) => this.log.warn(`Sweep: ${e instanceof Error ? e.message : e}`)), 5_000).unref?.();
    }
  }

  /** v2: customer messages of the last minutes that never got an AI run (lost waits after a restart) */
  async sweep(): Promise<number> {
    const since = new Date(Date.now() - SWEEP_LOOKBACK_MS);
    const rows = await this.db.$queryRaw<{ tenant_id: string; ticket_id: string; message_id: string }[]>`SELECT * FROM captain_unanswered_messages(${since}::timestamptz)`;
    for (const r of rows) this.scheduleRun(r.tenant_id, r.ticket_id, r.message_id);
    if (rows.length) this.log.log(`Sweep: ${rows.length} unanswered customer message(s) scheduled`);
    return rows.length;
  }

  /** v2: wait for more pieces from the customer; every new message starts the wait again */
  private scheduleRun(tenantId: string, ticketId: string, messageId: string) {
    let done!: () => void;
    const finished = new Promise<void>((resolve) => (done = resolve));
    this.running.add(finished);
    void finished.finally(() => this.running.delete(finished));
    const previous = this.waits.get(ticketId);
    if (previous) {
      clearTimeout(previous.timer);
      previous.done();
    }
    const timer = setTimeout(() => {
      this.waits.delete(ticketId);
      this.runOnce(tenantId, ticketId, messageId)
        .catch((e) => this.log.warn(`AI run for message ${messageId}: ${e instanceof Error ? e.message : e}`))
        .finally(done);
    }, Math.max(0, env.captainWaitMs));
    this.waits.set(ticketId, { timer, done });
  }

  /** v2: one run per chat at a time; a message that came in meanwhile gets one more run right after */
  private async runOnce(tenantId: string, ticketId: string, messageId: string): Promise<void> {
    if (this.busyTickets.has(ticketId)) {
      this.pendingAfterRun.set(ticketId, { tenantId, messageId });
      return;
    }
    this.busyTickets.add(ticketId);
    try {
      await this.onCustomerMessage(tenantId, ticketId, messageId);
    } finally {
      this.busyTickets.delete(ticketId);
      const next = this.pendingAfterRun.get(ticketId);
      if (next) {
        this.pendingAfterRun.delete(ticketId);
        await this.runOnce(next.tenantId, ticketId, next.messageId);
      }
    }
  }

  listRuns(tenantId: string, query: CaptainRunQueryDto) {
    return this.db.forTenant(tenantId, (tx) =>
      tx.captain_runs.findMany({
        where: query.ticket_id ? { ticket_id: query.ticket_id } : undefined,
        orderBy: { created_at: 'desc' },
        take: 50,
      }),
    );
  }

  async summary(tenantId: string, query: CaptainSummaryQueryDto) {
    const monthlyBudget = await this.config.captainMonthlyTokenBudget();
    return this.db.forTenant(tenantId, (tx) =>
      buildCaptainSummary(tx, {
        assistantId: query.assistant_id,
        range: query.range,
        monthlyBudget,
      }),
    );
  }

  async onTicketEvent(name: TicketEventName, event: TicketEvent): Promise<void> {
    if (name !== 'message_created' || !event.message?.id) return;

    // The AI takes seconds. It runs AFTER the customer's request is answered, so the message is confirmed at once
    // (and a slow AI can never make a provider's webhook time out).
    const messageId = event.message.id;
    if (this.v2 && env.aiServiceUrl && env.serviceToken) {
      this.scheduleRun(event.tenantId, event.ticketId, messageId);
      return;
    }
    const run: Promise<void> = this.onCustomerMessage(event.tenantId, event.ticketId, messageId)
      .catch((e) => this.log.warn(`AI run for message ${messageId}: ${e instanceof Error ? e.message : e}`))
      .finally(() => this.running.delete(run));
    this.running.add(run);
  }

  /**
   * One new customer message:
   *   1. a new email is sorted first (spam / not support): then the AI stays quiet
   *   2. the AI answers it (when the gate lets it)
   *   3. the priority: from the AI's answer, or (the AI did not answer) from the message's words; then the waiting rule
   */
  private async onCustomerMessage(tenantId: string, ticketId: string, messageId: string) {
    if (env.aiServiceUrl && env.serviceToken) {
      if (await this.triage.check(tenantId, ticketId, messageId)) return;
      const result = await this.processMessage(tenantId, ticketId, messageId);
      if (result.outcome !== 'skipped' && !result.sorted) {
        await this.priority.fromWords(tenantId, ticketId, messageId).catch((e) => this.log.warn(`Priority for message ${messageId}: ${e instanceof Error ? e.message : e}`));
      }
    }
    await this.priority.fromWaiting(tenantId, ticketId);
  }

  /**
   * The Playground: the same AI and the same tools as a real chat, but nothing real changes.
   * No ticket, message or run is saved; labels and handoffs only pretend (the AI service does that);
   * only tools that READ (GET) are given to the AI. A real ticket may be chosen to test with that customer's orders.
   */
  async playground(tenantId: string, dto: PlaygroundDto) {
    if (!env.aiServiceUrl || !env.serviceToken) throw new BadRequestException('The AI service is not set up (AI_SERVICE_URL and SERVICE_TOKEN)');
    const monthlyBudget = await this.config.captainMonthlyTokenBudget();

    const { context, skippedTools } = await this.db.forTenant(tenantId, async (tx) => {
      if (monthlyBudget > 0 && (await monthlyTokenUsage(tx, tenantId)) >= monthlyBudget) throw new BadRequestException('The monthly AI budget is used up');
      const assistant = await tx.captain_assistants.findUnique({ where: { id: dto.assistant_id } });
      if (!assistant) throw new BadRequestException('Unknown assistant');
      const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId } });
      const ticket = dto.ticket_id ? await tx.tickets.findUnique({ where: { id: dto.ticket_id }, include: { contacts: true, inboxes: true } }) : null;
      if (dto.ticket_id && !ticket) throw new BadRequestException('Unknown ticket');

      // The saved setup, with what the test setup replaces. A test never sees tools that could change something.
      const base = await buildCaptainContext(tx, {
        runId: randomUUID(),
        tenant,
        assistant: { ...assistant, instructions: [assistant.instructions, dto.knowledge ? `Extra reference for this test:\n${dto.knowledge}` : ''].filter(Boolean).join('\n\n') },
        inbox: ticket?.inboxes ?? ({ channel_type: 'web' } as never),
        ticket: ticket ?? ({ id: NO_TICKET_ID, status: 'open' } as never), // no ticket: an id that matches no messages
        contact: ticket?.contacts ?? null,
        labels: [],
      });
      const readOnly = await tx.captain_tools.findMany({ where: { assistant_id: assistant.id, enabled: true, method: 'GET' }, select: { id: true } });
      const readOnlyIds = new Set(readOnly.map((t) => t.id));
      const skippedTools = base.assistant.tools.filter((t) => !readOnlyIds.has(t.id)).map((t) => t.name);

      const history = [...(dto.history ?? []), { from: 'customer' as const, text: dto.message }].map((m) => ({ from: m.from, text: trimMessageText(m.text) }));
      return {
        skippedTools,
        context: {
          ...base,
          assistant: {
            ...base.assistant,
            guidelines: dto.guidelines ?? base.assistant.guidelines,
            guardrails: dto.guardrails ?? base.assistant.guardrails,
            scenarios: dto.scenarios ? dto.scenarios.map((s) => ({ id: undefined, title: s.title, description: s.description ?? '', instruction: s.instruction })) : base.assistant.scenarios,
            tools: base.assistant.tools.filter((t) => readOnlyIds.has(t.id)),
            review_on: false,
          },
          ticket: { id: ticket?.id ?? 'playground', channel: ticket?.inboxes.channel_type ?? 'web', status: 'open', labels: [], playground: true, real: !!ticket },
          ...(this.v2 ? { pipeline: 'v2', ticket_facts: {}, strikes: [], new_messages: [], chat_summary: '' } : {}),
          contact: ticket?.contacts ? base.contact : { name: 'Test customer', language: tenant.language, email_verified: false },
          history,
        },
      };
    });

    const result = await this.callAiService(context);
    return { ...result, skipped_tools: skippedTools };
  }

  /**
   * The Retry button on the note under a chat the AI could not answer: the AI tries the customer's last message again.
   * It worked: the chat goes back to the AI, as before. It failed again: a new note, and the chat stays with the person.
   */
  async retry(store: StoreContext, ticketId: string) {
    if (!env.aiServiceUrl || !env.serviceToken) throw new BadRequestException('The AI service is not set up (AI_SERVICE_URL and SERVICE_TOKEN)');
    const last = await this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, ticketId);
      return tx.messages.findFirst({ where: { ticket_id: ticketId, kind: 'incoming', sender_type: 'contact' }, orderBy: { created_at: 'desc' }, select: { id: true } });
    });
    if (!last) throw new BadRequestException('This chat has no message from the customer to answer');

    const run = await this.processMessage(store.tenantId, ticketId, last.id, true);
    if (run.outcome === 'replied' || run.outcome === 'drafted') await this.results.giveTicketBackToAi(store.tenantId, ticketId);
    return { outcome: run.outcome, message: this.retryMessage(run) };
  }

  private retryMessage({ outcome, reason }: RunResult): string {
    if (outcome === 'replied' || outcome === 'drafted') return 'Retry worked. The AI is answering this chat again.';
    if (outcome === 'resolved') return 'Retry worked. The AI marked this chat as solved.';
    if (outcome === 'handed_off') return 'The AI answered, but it asked for a person, so the chat stays with the team.';
    if (outcome === 'blocked') return `The AI can't answer this chat: ${BLOCKED_REASONS[reason ?? ''] ?? reason}.`;
    if (outcome === 'error') return 'The AI failed again, so the chat stays with the team. The new note says why.';
    return 'Nothing to retry.';
  }

  /** Waits until the AI runs started so far are finished (the tests use this) */
  async whenIdle() {
    await Promise.all([...this.running]);
  }

  /** retry: the Retry button (the chat is with a person now, and this message was already tried once) */
  private async processMessage(tenantId: string, ticketId: string, messageId: string, retry = false): Promise<RunResult> {
    const runId = randomUUID();
    const startedAt = Date.now();
    let assistantId: string | null = null;
    let ticket: tickets | null = null;
    let assistant: captain_assistants | null = null;

    try {
      const prepared = await this.prepareRun(runId, tenantId, ticketId, messageId, retry);
      if (!prepared) return { outcome: 'skipped' };
      ticket = prepared.ticket;
      assistant = prepared.assistant;

      if (prepared.blockedReason || !prepared.assistant || !prepared.context) {
        const reason = prepared.blockedReason ?? 'gate_blocked';
        assistantId = prepared.assistant?.id ?? null;
        if (this.v2 && reason === 'customer_rate_limit' && prepared.ticket.assigned_to_ai) {
          await this.pauseAi(tenantId, ticketId); // v2: too many runs an hour: the AI stops on the chat, nobody is assigned
          return { outcome: 'blocked', reason };
        }
        if (prepared.ticket.assigned_to_ai || reason === 'budget_exceeded') {
          await this.results.giveTicketToAgents(tenantId, ticketId, reason);
        }
        if (reason === 'budget_exceeded' && assistantId) {
          await this.recordRun(tenantId, {
            runId,
            assistantId,
            ticketId,
            messageId,
            outcome: 'error',
            toolsUsed: [],
            faqIdsUsed: [],
            model: null,
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: Date.now() - startedAt,
            error: 'budget_exceeded',
          });
        }
        return { outcome: 'blocked', reason };
      }

      assistantId = prepared.assistant.id;
      // v2: one run can answer several new messages; it is saved under the newest one, so no second run answers it again
      const newIds = (prepared.context as { new_message_ids?: string[] }).new_message_ids;
      const answeredId = newIds?.length ? newIds[newIds.length - 1] : messageId;
      if (!retry && answeredId !== messageId && (await this.alreadyAnswered(tenantId, answeredId))) return { outcome: 'skipped' };
      const raw = await this.callAiService(prepared.context);
      // v2 decides send / draft itself (QA, review); the old "order status mode" switch only applies to the old flow
      const aiResult = raw.pipeline === 'v2' ? raw : withOrderStatusMode(raw, prepared.assistant.order_status_mode);
      await this.results.apply({
        tenantId,
        ticket: prepared.ticket,
        assistant: prepared.assistant,
        result: aiResult,
      });

      await this.recordRun(tenantId, {
        runId,
        assistantId,
        ticketId,
        messageId: answeredId,
        outcome: aiResult.outcome,
        toolsUsed: aiResult.tools_used,
        faqIdsUsed: aiResult.sources.map((s) => s.id).filter((id) => UUID_PATTERN.test(id)),
        model: aiResult.usage.model || null,
        inputTokens: aiResult.usage.input_tokens,
        outputTokens: aiResult.usage.output_tokens,
        latencyMs: aiResult.usage.latency_ms || Date.now() - startedAt,
        error: aiResult.error ?? null,
        trace: aiResult.trace,
      });
      if (aiResult.pipeline === 'v2') void this.refreshSummary(tenantId, ticketId).catch((e) => this.log.warn(`Chat summary ${ticketId}: ${e instanceof Error ? e.message : e}`));
      return { outcome: aiResult.outcome, sorted: Boolean(aiResult.triage) };
    } catch (err) {
      const reason = this.shortError(err);
      this.log.warn(`Captain run ${runId} failed on ticket ${ticketId}: ${reason}`);
      await this.recordErrorFallback(tenantId, {
        runId,
        assistantId,
        ticket,
        assistant,
        ticketId,
        messageId,
        latencyMs: Date.now() - startedAt,
        error: reason,
        why: this.failureReason(err),
      });
      return { outcome: 'error' };
    }
  }

  /** Why the AI could not reply, in words for the note the team sees */
  private failureReason(err: unknown): string {
    if (err instanceof Error && err.name === 'TimeoutError') return `The AI service did not answer within ${AI_REPLY_TIMEOUT_MS / 1000} seconds.`;
    if (err instanceof TypeError && err.message === 'fetch failed') return 'The AI service could not be reached.';
    return `A technical error stopped the AI (${this.shortError(err).slice(0, 150)}).`;
  }

  private async prepareRun(runId: string, tenantId: string, ticketId: string, messageId: string, retry = false) {
    const monthlyBudget = await this.config.captainMonthlyTokenBudget();
    if (this.v2) await this.readAttachments(tenantId, ticketId).catch((e) => this.log.warn(`Attachments ${ticketId}: ${e instanceof Error ? e.message : e}`));

    return this.db.forTenant(tenantId, async (tx) => {
      const message = await tx.messages.findUnique({ where: { id: messageId } });
      if (!message || message.kind !== 'incoming' || message.sender_type !== 'contact') return null;

      if (!retry) {
        const existingRun = await tx.captain_runs.findFirst({ where: { message_id: messageId }, select: { id: true } });
        if (existingRun) return null;
      }

      const ticket = await tx.tickets.findUnique({
        where: { id: ticketId },
        include: {
          tenants: true,
          contacts: true,
          ticket_labels: { include: { labels: { select: { title: true } } } },
          inboxes: { include: { captain_assistants: true, inbox_business_hours: true } },
        },
      });
      if (!ticket) return null;

      const labels = ticket.ticket_labels.map((tl) => tl.labels.title);
      const assistant = ticket.inboxes.captain_assistants;
      const gate = await evaluateCaptainGate(tx, {
        tenant: ticket.tenants,
        inbox: ticket.inboxes,
        ticket: retry ? { ...ticket, assigned_to_ai: true, assignee_member_id: null } : ticket, // Retry: a person has the chat, the AI may still try
        contact: ticket.contacts,
        assistant,
        labels,
        monthlyBudget,
        pipeline: this.v2 ? 'v2' : 'v1',
      });

      if (!gate.allowed) {
        return { blockedReason: gate.reason ?? 'gate_blocked', ticket, assistant, context: null };
      }

      const contextParams = { runId, tenant: ticket.tenants, assistant: assistant!, inbox: ticket.inboxes, ticket, contact: ticket.contacts, labels };
      const context = this.v2 ? await buildCaptainContextV2(tx, contextParams, messageId) : await buildCaptainContext(tx, contextParams);
      return { blockedReason: null, ticket, assistant: assistant!, context };
    });
  }

  private async callAiService(context: object): Promise<AiReplyResponseDto> {
    const response = await fetch(`${env.aiServiceUrl}/v1/reply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-token': env.serviceToken,
      },
      body: JSON.stringify(context),
      signal: AbortSignal.timeout(AI_REPLY_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`AI service returned HTTP ${response.status}`);
    }
    const raw = (await response.json()) as Record<string, unknown>;
    const dto = plainToInstance(AiReplyResponseDto, raw);
    await validateOrReject(dto, { whitelist: true, forbidNonWhitelisted: false });
    return dto;
  }

  private recordRun(
    tenantId: string,
    data: {
      runId: string;
      assistantId: string | null;
      ticketId: string;
      messageId: string;
      outcome: string;
      toolsUsed: unknown[];
      faqIdsUsed: string[];
      model: string | null;
      inputTokens: number;
      outputTokens: number;
      latencyMs: number;
      error: string | null;
      trace?: Record<string, unknown>;
    },
  ) {
    return this.db.forTenant(tenantId, (tx) =>
      tx.captain_runs.create({
        data: {
          id: data.runId,
          tenant_id: tenantId,
          assistant_id: data.assistantId,
          source: 'ticket',
          ticket_id: data.ticketId,
          message_id: data.messageId,
          outcome: data.outcome,
          tools_used: data.toolsUsed as Prisma.InputJsonValue,
          faq_ids_used: data.faqIdsUsed,
          model: data.model,
          input_tokens: data.inputTokens,
          output_tokens: data.outputTokens,
          latency_ms: data.latencyMs,
          error: data.error,
          trace: (data.trace ?? {}) as Prisma.InputJsonValue,
        },
      }),
    );
  }

  private async alreadyAnswered(tenantId: string, messageId: string): Promise<boolean> {
    return this.db.forTenant(tenantId, async (tx) => !!(await tx.captain_runs.findFirst({ where: { message_id: messageId }, select: { id: true } })));
  }

  /** v2: too many AI runs an hour for one customer: the AI stops on this chat; nobody is assigned or notified */
  private async pauseAi(tenantId: string, ticketId: string) {
    const updated = await this.db.forTenant(tenantId, async (tx) => {
      const saved = await tx.tickets.update({ where: { id: ticketId }, data: { assigned_to_ai: false }, include: TICKET_VIEW });
      await addActivity(tx, tenantId, ticketId, 'The AI paused on this chat: this customer started over 30 AI answers in one hour. Give the chat back to the AI to turn it on again.');
      return saved;
    });
    this.realtime.toStore(tenantId, 'ticket.updated', updated);
  }

  /** The admin turns the AI back on for a chat that was turned off after suspicious messages (v2) */
  async unblock(store: StoreContext, ticketId: string) {
    const ticket = await this.db.forTenant(store.tenantId, async (tx) => {
      const before = await mustSeeTicket(tx, store, ticketId);
      const { ai_blocked: _blocked, ai_muted: _muted, ...rest } = (before.custom_attributes ?? {}) as Record<string, unknown>;
      const saved = await tx.tickets.update({ where: { id: ticketId }, data: { custom_attributes: rest as Prisma.InputJsonValue }, include: TICKET_VIEW });
      await addActivity(tx, store.tenantId, ticketId, `${store.name} allowed the AI on this chat again`);
      return saved;
    });
    this.realtime.toStore(store.tenantId, 'ticket.updated', ticket);
    return ticket;
  }

  /**
   * v2: the AI reads a new image or PDF once, before it answers (at most 6 s), and its short summary is saved on the attachment.
   * The AI never gets the file itself again, only that one line.
   */
  private async readAttachments(tenantId: string, ticketId: string) {
    const files = await this.db.forTenant(tenantId, (tx) =>
      tx.message_attachments.findMany({
        where: { ai_status: null, messages: { ticket_id: ticketId, kind: 'incoming', sender_type: 'contact' }, created_at: { gte: new Date(Date.now() - 60 * 60_000) } },
        select: { id: true, file_name: true, content_type: true, size_bytes: true, storage_key: true },
        take: 4,
      }),
    );
    const readable = files.filter((f) => (f.content_type.startsWith('image/') || f.content_type === 'application/pdf') && Number(f.size_bytes) <= MAX_ATTACHMENT_BYTES);
    const skipped = files.filter((f) => !readable.includes(f));
    if (skipped.length) await this.db.forTenant(tenantId, (tx) => tx.message_attachments.updateMany({ where: { id: { in: skipped.map((f) => f.id) } }, data: { ai_status: 'skipped' } }));
    await Promise.all(
      readable.map(async (f) => {
        try {
          const bytes = await this.storage.read(f.storage_key);
          const res = await fetch(`${env.aiServiceUrl}/v1/attachment`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
            body: JSON.stringify({ file_name: f.file_name, content_type: f.content_type, data_base64: Buffer.from(bytes).toString('base64') }),
            signal: AbortSignal.timeout(ATTACHMENT_WAIT_MS),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const out = (await res.json()) as { summary?: string; is_payment?: boolean; pages?: number };
          await this.db.forTenant(tenantId, (tx) =>
            tx.message_attachments.update({ where: { id: f.id }, data: { ai_status: 'done', ai_summary: maskSensitiveText(out.summary ?? '').slice(0, 400), ai_is_payment: !!out.is_payment, ai_pages: out.pages ?? null } }),
          );
        } catch (e) {
          this.log.warn(`Attachment ${f.id} not read: ${e instanceof Error ? e.message : e}`);
          await this.db.forTenant(tenantId, (tx) => tx.message_attachments.update({ where: { id: f.id }, data: { ai_status: 'failed' } }));
        }
      }),
    );
  }

  /** v2: the summary of the older messages (everything before the last 5), made again in the background once 2 more left the window */
  private async refreshSummary(tenantId: string, ticketId: string) {
    const data = await this.db.forTenant(tenantId, async (tx) => {
      const ticket = await tx.tickets.findUnique({ where: { id: ticketId }, select: { custom_attributes: true } });
      const total = await tx.messages.count({ where: { ticket_id: ticketId, kind: { in: ['incoming', 'outgoing'] } } });
      const attrs = (ticket?.custom_attributes ?? {}) as Record<string, unknown>;
      const covered = Number(attrs.chat_summary_count ?? 0);
      const older = total - V2_HISTORY_MESSAGES;
      if (older <= 0 || older - covered < SUMMARY_EVERY) return null;
      const messages = await tx.messages.findMany({
        where: { ticket_id: ticketId, kind: { in: ['incoming', 'outgoing'] } },
        orderBy: { created_at: 'asc' },
        skip: Math.max(0, covered - 2),
        take: older - Math.max(0, covered - 2),
        select: { content: true, sender_type: true },
      });
      return { attrs, older, previous: typeof attrs.chat_summary === 'string' ? attrs.chat_summary : '', messages };
    });
    if (!data) return;
    const res = await fetch(`${env.aiServiceUrl}/v1/summary`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
      body: JSON.stringify({ summary: data.previous, messages: data.messages.map((m) => ({ from: m.sender_type === 'contact' ? 'customer' : 'assistant', text: maskSensitiveText(m.content).slice(0, 2000) })) }),
      signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const out = (await res.json()) as { summary?: string };
    if (!out.summary) return;
    await this.db.forTenant(tenantId, async (tx) => {
      const ticket = await tx.tickets.findUnique({ where: { id: ticketId }, select: { custom_attributes: true } });
      const attrs = { ...((ticket?.custom_attributes ?? {}) as Record<string, unknown>), chat_summary: maskSensitiveText(out.summary!).slice(0, 1500), chat_summary_count: data.older };
      await tx.tickets.update({ where: { id: ticketId }, data: { custom_attributes: attrs as Prisma.InputJsonValue } });
    });
  }

  private async recordErrorFallback(
    tenantId: string,
    data: {
      runId: string;
      assistantId: string | null;
      ticket: tickets | null; // null: the run broke before the ticket was read
      assistant: captain_assistants | null;
      ticketId: string;
      messageId: string;
      latencyMs: number;
      error: string;
      why: string;
    },
  ) {
    try {
      if (data.ticket) await this.results.aiFailed(tenantId, data.ticket, data.assistant, data.why);
      else await this.results.giveTicketToAgents(tenantId, data.ticketId, 'AI error');
      await this.db.forTenant(tenantId, (tx) =>
        tx.captain_runs.create({
          data: {
            id: data.runId,
            tenant_id: tenantId,
            assistant_id: data.assistantId,
            source: 'ticket',
            ticket_id: data.ticketId,
            message_id: data.messageId,
            outcome: 'error',
            latency_ms: data.latencyMs,
            error: data.error,
          },
        }),
      );
    } catch (inner) {
      this.log.warn(`Could not write Captain error run: ${this.shortError(inner)}`);
    }
  }

  private shortError(err: unknown): string {
    if (Array.isArray(err)) return 'Invalid AI response format';
    const msg = err instanceof Error ? err.message : String(err);
    return msg.replace(/\s+/g, ' ').slice(0, MAX_ERROR_CHARS);
  }
}
