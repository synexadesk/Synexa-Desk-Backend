import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService, Tx } from '../../database/database.service';
import { KnowledgeSyncService } from '../captain-knowledge/knowledge-sync';
import {
  CreateAssistantDto,
  CreateRuleDto,
  CreateScenarioDto,
  ReorderRulesDto,
  ReorderScenariosDto,
  UpdateAssistantDto,
  UpdateRuleDto,
  UpdateScenarioDto,
} from './captain-assistants.dto';

const DEFAULT_HANDOFF = "Let me connect you with someone from our team. They'll reply here shortly.";
const DEFAULT_RESOLUTION = 'Glad I could help! This conversation is now closed. Message us anytime.';

const ASSISTANT_INCLUDE: Prisma.captain_assistantsInclude = {
  captain_rules: { orderBy: [{ kind: 'asc' }, { position: 'asc' }, { id: 'asc' }] },
  inboxes: { select: { id: true, name: true, channel_type: true } },
};

@Injectable()
export class CaptainAssistantsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly knowledge: KnowledgeSyncService,
  ) {}

  list(tenantId: string) {
    return this.db.forTenant(tenantId, (tx) =>
      tx.captain_assistants.findMany({
        include: ASSISTANT_INCLUDE,
        orderBy: [{ created_at: 'asc' }, { name: 'asc' }], // the name too: two made at the same moment always come in the same order
      }),
    );
  }

  get(tenantId: string, id: string) {
    return this.db.forTenant(tenantId, (tx) =>
      tx.captain_assistants.findUniqueOrThrow({
        where: { id },
        include: {
          ...ASSISTANT_INCLUDE,
          captain_scenarios: { orderBy: [{ position: 'asc' }, { created_at: 'asc' }] },
        },
      }),
    );
  }

  create(tenantId: string, dto: CreateAssistantDto) {
    return this.db.forTenant(tenantId, async (tx) => {
      await mustBeInStore('agent', [dto.reviewer_member_id], (ids) =>
        tx.tenant_members.count({ where: { id: { in: ids } } }),
      );
      return tx.captain_assistants.create({
        data: {
          tenant_id: tenantId,
          name: dto.name.trim(),
          description: dto.description ?? '',
          product_name: dto.product_name ?? '',
          avatar_url: dto.avatar_url ?? null,
          instructions: dto.instructions ?? '',
          feature_conversation_faqs: dto.feature_conversation_faqs ?? true,
          feature_memories: dto.feature_memories ?? false,
          feature_citations: dto.feature_citations ?? true,
          feature_contact_attributes: dto.feature_contact_attributes ?? true,
          review_enabled: dto.review_enabled ?? false,
          order_status_mode: dto.order_status_mode ?? 'review',
          cancel_order_mode: dto.cancel_order_mode ?? 'approval',
          refund_order_mode: dto.refund_order_mode ?? 'approval',
          reviewer_member_id: dto.review_by_anyone ? null : (dto.reviewer_member_id ?? null),
          review_by_anyone: dto.review_by_anyone ?? false,
          inactivity_mode: dto.inactivity_mode ?? 'review',
          inactivity_minutes: dto.inactivity_minutes ?? 60,
          send_resolution_message: dto.send_resolution_message ?? true,
          resolution_message: dto.resolution_message ?? DEFAULT_RESOLUTION,
          handoff_message: dto.handoff_message ?? DEFAULT_HANDOFF,
          email_signature_html: dto.email_signature_html ?? '',
          audience_mode: dto.audience_mode ?? 'everyone',
          audience_match: dto.audience_match ?? 'all',
          audience_conditions: (dto.audience_conditions ?? []) as unknown as Prisma.InputJsonValue,
          schedule: dto.schedule ?? 'always',
        },
        include: ASSISTANT_INCLUDE,
      });
    });
  }

  update(tenantId: string, id: string, dto: UpdateAssistantDto) {
    return this.db.forTenant(tenantId, async (tx) => {
      await mustBeInStore('agent', [dto.reviewer_member_id], (ids) =>
        tx.tenant_members.count({ where: { id: { in: ids } } }),
      );
      const { audience_conditions, review_by_anyone, reviewer_member_id, ...rest } = dto;
      return tx.captain_assistants.update({
        where: { id },
        data: {
          ...rest,
          ...(review_by_anyone !== undefined ? { review_by_anyone } : {}),
          ...(review_by_anyone
            ? { reviewer_member_id: null }
            : reviewer_member_id !== undefined
              ? { reviewer_member_id }
              : {}),
          ...(audience_conditions !== undefined
            ? { audience_conditions: audience_conditions as unknown as Prisma.InputJsonValue }
            : {}),
          updated_at: new Date(),
        },
        include: ASSISTANT_INCLUDE,
      });
    });
  }

  async remove(tenantId: string, id: string) {
    const knowledgeIds = await this.db.forTenant(tenantId, async (tx) => {
      const faqs = await tx.captain_faqs.findMany({ where: { assistant_id: id }, select: { id: true } });
      const documents = await tx.captain_documents.findMany({ where: { assistant_id: id }, select: { id: true } });
      await tx.captain_assistants.delete({ where: { id } }); // its FAQs and documents are deleted with it
      return [...faqs, ...documents].map((row) => row.id);
    });
    // ...and taken out of the AI's search index too, so they never show up in a search again
    for (const knowledgeId of knowledgeIds) await this.knowledge.deleteItem(tenantId, knowledgeId);
    return { ok: true };
  }

  // ---------- Inbox attachments ----------

  attachInbox(tenantId: string, assistantId: string, inboxId: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      await mustBeInStore('inbox', [inboxId], (ids) => tx.inboxes.count({ where: { id: { in: ids } } }));
      return tx.inboxes.update({
        where: { id: inboxId },
        data: { assistant_id: assistantId },
        select: { id: true, name: true, channel_type: true, assistant_id: true },
      });
    });
  }

  detachInbox(tenantId: string, assistantId: string, inboxId: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      const inbox = await tx.inboxes.findFirst({ where: { id: inboxId, assistant_id: assistantId } });
      if (!inbox) throw new NotFoundException('Inbox is not connected to this assistant');
      return tx.inboxes.update({
        where: { id: inboxId },
        data: { assistant_id: null },
        select: { id: true, name: true, channel_type: true, assistant_id: true },
      });
    });
  }

  // ---------- Rules (guardrail / guideline) ----------

  listRules(tenantId: string, assistantId: string, kind?: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      return tx.captain_rules.findMany({
        where: { assistant_id: assistantId, ...(kind ? { kind } : {}) },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
    });
  }

  createRule(tenantId: string, assistantId: string, dto: CreateRuleDto) {
    const items = (dto.contents ?? (dto.content !== undefined ? [dto.content] : []))
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) throw new BadRequestException('Rule content is required');

    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      const existing = await tx.captain_rules.count({
        where: { assistant_id: assistantId, kind: dto.kind },
      });
      const startPos = dto.position ?? existing;
      const created = [];
      for (let i = 0; i < items.length; i++) {
        created.push(
          await tx.captain_rules.create({
            data: {
              tenant_id: tenantId,
              assistant_id: assistantId,
              kind: dto.kind,
              content: items[i],
              position: startPos + i,
            },
          }),
        );
      }
      return dto.contents ? created : created[0];
    });
  }

  updateRule(tenantId: string, assistantId: string, ruleId: string, dto: UpdateRuleDto) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureRule(tx, assistantId, ruleId);
      return tx.captain_rules.update({
        where: { id: ruleId },
        data: {
          ...(dto.content !== undefined ? { content: dto.content.trim() } : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
        },
      });
    });
  }

  reorderRules(tenantId: string, assistantId: string, dto: ReorderRulesDto) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      await mustBeInStore('rule', dto.rule_ids, (ids) =>
        tx.captain_rules.count({ where: { id: { in: ids }, assistant_id: assistantId, kind: dto.kind } }),
      );
      for (let i = 0; i < dto.rule_ids.length; i++) {
        await tx.captain_rules.update({ where: { id: dto.rule_ids[i] }, data: { position: i } });
      }
      return tx.captain_rules.findMany({
        where: { assistant_id: assistantId, kind: dto.kind },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
    });
  }

  removeRule(tenantId: string, assistantId: string, ruleId: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureRule(tx, assistantId, ruleId);
      await tx.captain_rules.delete({ where: { id: ruleId } });
      return { ok: true };
    });
  }

  // ---------- Scenarios ----------

  listScenarios(tenantId: string, assistantId: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      return tx.captain_scenarios.findMany({
        where: { assistant_id: assistantId },
        orderBy: [{ position: 'asc' }, { created_at: 'asc' }],
      });
    });
  }

  async createScenario(tenantId: string, assistantId: string, dto: CreateScenarioDto) {
    const row = await this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      const count = await tx.captain_scenarios.count({ where: { assistant_id: assistantId } });
      return tx.captain_scenarios.create({
        data: {
          tenant_id: tenantId,
          assistant_id: assistantId,
          title: dto.title.trim(),
          description: dto.description.trim(),
          instruction: dto.instruction.trim(),
          enabled: dto.enabled ?? true,
          position: dto.position ?? count,
        },
      });
    });
    await this.knowledge.syncScenario(tenantId, row); // the scenario search (S) finds it by meaning
    return row;
  }

  async updateScenario(tenantId: string, assistantId: string, scenarioId: string, dto: UpdateScenarioDto) {
    const row = await this.db.forTenant(tenantId, async (tx) => {
      await this.ensureScenario(tx, assistantId, scenarioId);
      return tx.captain_scenarios.update({
        where: { id: scenarioId },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
          ...(dto.instruction !== undefined ? { instruction: dto.instruction.trim() } : {}),
          ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
          updated_at: new Date(),
        },
      });
    });
    if (dto.title !== undefined || dto.description !== undefined || dto.enabled !== undefined) await this.knowledge.syncScenario(tenantId, row);
    return row;
  }

  reorderScenarios(tenantId: string, assistantId: string, dto: ReorderScenariosDto) {
    return this.db.forTenant(tenantId, async (tx) => {
      await this.ensureAssistant(tx, assistantId);
      await mustBeInStore('scenario', dto.scenario_ids, (ids) =>
        tx.captain_scenarios.count({ where: { id: { in: ids }, assistant_id: assistantId } }),
      );
      for (let i = 0; i < dto.scenario_ids.length; i++) {
        await tx.captain_scenarios.update({ where: { id: dto.scenario_ids[i] }, data: { position: i } });
      }
      return tx.captain_scenarios.findMany({
        where: { assistant_id: assistantId },
        orderBy: [{ position: 'asc' }, { created_at: 'asc' }],
      });
    });
  }

  async removeScenario(tenantId: string, assistantId: string, scenarioId: string) {
    const result = await this.db.forTenant(tenantId, async (tx) => {
      await this.ensureScenario(tx, assistantId, scenarioId);
      await tx.captain_scenarios.delete({ where: { id: scenarioId } });
      return { ok: true };
    });
    await this.knowledge.deleteChunks(tenantId, scenarioId).catch(() => undefined);
    return result;
  }

  private async ensureAssistant(tx: Tx, assistantId: string) {
    await tx.captain_assistants.findUniqueOrThrow({ where: { id: assistantId }, select: { id: true } });
  }

  private async ensureRule(tx: Tx, assistantId: string, ruleId: string) {
    const rule = await tx.captain_rules.findFirst({ where: { id: ruleId, assistant_id: assistantId }, select: { id: true } });
    if (!rule) throw new NotFoundException('Rule not found');
  }

  private async ensureScenario(tx: Tx, assistantId: string, scenarioId: string) {
    const scenario = await tx.captain_scenarios.findFirst({
      where: { id: scenarioId, assistant_id: assistantId },
      select: { id: true },
    });
    if (!scenario) throw new NotFoundException('Scenario not found');
  }
}
