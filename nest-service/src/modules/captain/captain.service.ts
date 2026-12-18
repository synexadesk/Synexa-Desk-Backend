import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateOrReject } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { PlatformConfig } from '../../common/platform-config';
import { TicketEvent, TicketEventName, TicketEvents } from '../../common/ticket-events';
import { UUID_PATTERN } from '../../common/values';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { buildCaptainContext, trimMessageText } from './captain-context';
import { evaluateCaptainGate, monthlyTokenUsage } from './captain-gate';
import { CaptainResultHandler } from './captain-result';
import { buildCaptainSummary } from './captain-summary';
import { AiReplyResponseDto, CaptainRunQueryDto, CaptainSummaryQueryDto, PlaygroundDto } from './captain.dto';
import { EmailTriage } from './email-triage';

export const AI_REPLY_TIMEOUT_MS = 30_000;
const MAX_ERROR_CHARS = 300;
const NO_TICKET_ID = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class CaptainService implements OnModuleInit {
  private readonly log = new Logger('Captain');
  private readonly running = new Set<Promise<void>>(); // AI runs that are still going

  constructor(
    private readonly db: DatabaseService,
    private readonly events: TicketEvents,
    private readonly config: PlatformConfig,
    private readonly results: CaptainResultHandler,
    private readonly triage: EmailTriage,
  ) {}

  onModuleInit() {
    this.events.listen((name, event) => this.onTicketEvent(name, event));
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
    if (!env.aiServiceUrl || !env.serviceToken) return;

    // The AI takes seconds. It runs AFTER the customer's request is answered, so the message is confirmed at once
    // (and a slow AI can never make a provider's webhook time out).
    const messageId = event.message.id;
    // A new email is sorted first (spam / not support): then the AI stays quiet
    const run: Promise<void> = this.triage
      .check(event.tenantId, event.ticketId, messageId)
      .then((sortedOut) => (sortedOut ? undefined : this.processMessage(event.tenantId, event.ticketId, messageId)))
      .catch((e) => this.log.warn(`AI run for message ${messageId}: ${e instanceof Error ? e.message : e}`))
      .finally(() => this.running.delete(run));
    this.running.add(run);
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
          contact: ticket?.contacts ? base.contact : { name: 'Test customer', language: tenant.language, email_verified: false },
          history,
        },
      };
    });

    const result = await this.callAiService(context);
    return { ...result, skipped_tools: skippedTools };
  }

  /** Waits until the AI runs started so far are finished (the tests use this) */
  async whenIdle() {
    await Promise.all([...this.running]);
  }

  private async processMessage(tenantId: string, ticketId: string, messageId: string): Promise<void> {
    const runId = randomUUID();
    const startedAt = Date.now();
    let assistantId: string | null = null;

    try {
      const prepared = await this.prepareRun(runId, tenantId, ticketId, messageId);
      if (!prepared) return;

      if (prepared.blockedReason || !prepared.assistant || !prepared.context) {
        const reason = prepared.blockedReason ?? 'gate_blocked';
        assistantId = prepared.assistant?.id ?? null;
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
        return;
      }

      assistantId = prepared.assistant.id;
      const aiResult = await this.callAiService(prepared.context);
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
        messageId,
        outcome: aiResult.outcome,
        toolsUsed: aiResult.tools_used,
        faqIdsUsed: aiResult.sources.map((s) => s.id).filter((id) => UUID_PATTERN.test(id)),
        model: aiResult.usage.model || null,
        inputTokens: aiResult.usage.input_tokens,
        outputTokens: aiResult.usage.output_tokens,
        latencyMs: aiResult.usage.latency_ms || Date.now() - startedAt,
        error: aiResult.error ?? null,
      });
    } catch (err) {
      const reason = this.shortError(err);
      this.log.warn(`Captain run ${runId} failed on ticket ${ticketId}: ${reason}`);
      await this.recordErrorFallback(tenantId, {
        runId,
        assistantId,
        ticketId,
        messageId,
        latencyMs: Date.now() - startedAt,
        error: reason,
      });
    }
  }

  private async prepareRun(runId: string, tenantId: string, ticketId: string, messageId: string) {
    const monthlyBudget = await this.config.captainMonthlyTokenBudget();

    return this.db.forTenant(tenantId, async (tx) => {
      const message = await tx.messages.findUnique({ where: { id: messageId } });
      if (!message || message.kind !== 'incoming' || message.sender_type !== 'contact') return null;

      const existingRun = await tx.captain_runs.findFirst({ where: { message_id: messageId }, select: { id: true } });
      if (existingRun) return null;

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
        ticket,
        contact: ticket.contacts,
        assistant,
        labels,
        monthlyBudget,
      });

      if (!gate.allowed) {
        return { blockedReason: gate.reason ?? 'gate_blocked', ticket, assistant, context: null };
      }

      const context = await buildCaptainContext(tx, {
        runId,
        tenant: ticket.tenants,
        assistant: assistant!,
        inbox: ticket.inboxes,
        ticket,
        contact: ticket.contacts,
        labels,
      });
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
        },
      }),
    );
  }

  private async recordErrorFallback(
    tenantId: string,
    data: { runId: string; assistantId: string | null; ticketId: string; messageId: string; latencyMs: number; error: string },
  ) {
    try {
      await this.results.giveTicketToAgents(tenantId, data.ticketId, data.error);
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
