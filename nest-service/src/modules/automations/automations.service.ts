import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { TicketEvent, TicketEventName, TicketEvents } from '../../common/ticket-events';
import { DatabaseService, Tx } from '../../database/database.service';
import { CreateAutomationDto, UpdateAutomationDto } from './automations.dto';
import { Condition, ruleFits } from './rule-conditions';
import { TicketAction, TicketActionsService } from './ticket-actions.service';

/**
 * Settings → Automation: "WHEN <event> IF <conditions> THEN <actions>".
 *   e.g. when a customer writes, if the message contains "refund" → add the label "refund" + priority high.
 * Rules listen to ticket events (common/ticket-events.ts). Changes made BY a rule don't start rules again,
 * so two rules can never trigger each other forever.
 */
@Injectable()
export class AutomationsService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly events: TicketEvents,
    private readonly actions: TicketActionsService,
  ) {}

  onModuleInit() {
    this.events.listen((name, event) => this.runRules(name, event));
  }

  // ---------- Settings → Automation ----------

  list(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.automation_rules.findMany({ orderBy: [{ position: 'asc' }, { created_at: 'asc' }] }));
  }

  create(store: StoreContext, dto: CreateAutomationDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await this.check(tx, dto);
      return tx.automation_rules.create({ data: { ...this.toData(dto), tenant_id: store.tenantId } as Prisma.automation_rulesUncheckedCreateInput });
    });
  }

  update(store: StoreContext, id: string, dto: UpdateAutomationDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await tx.automation_rules.findUniqueOrThrow({ where: { id } });
      await this.check(tx, dto);
      return tx.automation_rules.update({ where: { id }, data: this.toData(dto) });
    });
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.automation_rules.delete({ where: { id } }));
    return { ok: true };
  }

  // ---------- Running the rules ----------

  /** A ticket event happened: every enabled rule for that event whose conditions fit runs its actions, in order */
  async runRules(name: TicketEventName, event: TicketEvent) {
    const rules = await this.db.forTenant(event.tenantId, (tx) =>
      tx.automation_rules.findMany({ where: { event_name: name, enabled: true }, orderBy: [{ position: 'asc' }, { created_at: 'asc' }] }),
    );
    for (const rule of rules) {
      // Read the ticket again for each rule: an earlier rule may have changed it
      const ticket = await this.db.forTenant(event.tenantId, (tx) =>
        tx.tickets.findUniqueOrThrow({ where: { id: event.ticketId }, include: { inboxes: true, ticket_labels: true } }),
      );
      const conditions = rule.conditions as unknown as Condition[];
      if (!ruleFits({ match: rule.match, conditions }, ticket, event.message)) continue;
      await this.actions.run(event.tenantId, event.ticketId, rule.actions as unknown as TicketAction[], { name: `Automation "${rule.name}"` });
    }
  }

  // ---------- helpers ----------

  // The ids in the actions must be from this store (conditions may name anything: they just won't fit)
  private async check(tx: Tx, dto: UpdateAutomationDto) {
    if (dto.actions) await this.actions.checkActions(tx, dto.actions);
    // A rule runs by itself: it must never cancel or refund an order. That is for an agent with a macro.
    if (dto.actions?.some((a) => a.type.startsWith('shopify_'))) throw new BadRequestException('Shopify order actions can only be used in a macro');
  }

  // The DTO's lists → JSON columns
  private toData(dto: UpdateAutomationDto) {
    const { conditions, actions, ...rest } = dto;
    return {
      ...rest,
      ...(conditions ? { conditions: conditions as unknown as Prisma.InputJsonArray } : {}),
      ...(actions ? { actions: actions as unknown as Prisma.InputJsonArray } : {}),
    };
  }
}
