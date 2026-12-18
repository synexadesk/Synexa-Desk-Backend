import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import {
  AttachInboxDto,
  CreateAssistantDto,
  CreateRuleDto,
  CreateScenarioDto,
  ReorderRulesDto,
  ReorderScenariosDto,
  UpdateAssistantDto,
  UpdateRuleDto,
  UpdateScenarioDto,
} from './captain-assistants.dto';
import { CaptainAssistantsService } from './captain-assistants.service';

@Controller('captain/assistants')
export class CaptainAssistantsController {
  constructor(private readonly service: CaptainAssistantsService) {}

  @Get()
  list(@Store() store: StoreContext) {
    return this.service.list(store.tenantId);
  }

  @Get(':id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(store.tenantId, id);
  }

  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateAssistantDto) {
    return this.service.create(store.tenantId, dto);
  }

  @AdminOnly()
  @Patch(':id')
  update(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAssistantDto,
  ) {
    return this.service.update(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(store.tenantId, id);
  }

  // ---------- Connected Inboxes ----------

  @AdminOnly()
  @Post(':id/inboxes')
  attachInbox(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AttachInboxDto,
  ) {
    return this.service.attachInbox(store.tenantId, id, dto.inbox_id);
  }

  @AdminOnly()
  @Delete(':id/inboxes/:inboxId')
  detachInbox(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('inboxId', ParseUUIDPipe) inboxId: string,
  ) {
    return this.service.detachInbox(store.tenantId, id, inboxId);
  }

  // ---------- Rules (guardrail / guideline) ----------

  @Get(':id/rules')
  listRules(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('kind') kind?: string,
  ) {
    return this.service.listRules(store.tenantId, id, kind);
  }

  @AdminOnly()
  @Post(':id/rules')
  createRule(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateRuleDto,
  ) {
    return this.service.createRule(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Put(':id/rules/reorder')
  reorderRules(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderRulesDto,
  ) {
    return this.service.reorderRules(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Patch(':id/rules/:ruleId')
  updateRule(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Body() dto: UpdateRuleDto,
  ) {
    return this.service.updateRule(store.tenantId, id, ruleId, dto);
  }

  @AdminOnly()
  @Delete(':id/rules/:ruleId')
  removeRule(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
  ) {
    return this.service.removeRule(store.tenantId, id, ruleId);
  }

  // ---------- Scenarios ----------

  @Get(':id/scenarios')
  listScenarios(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.listScenarios(store.tenantId, id);
  }

  @AdminOnly()
  @Post(':id/scenarios')
  createScenario(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateScenarioDto,
  ) {
    return this.service.createScenario(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Put(':id/scenarios/reorder')
  reorderScenarios(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderScenariosDto,
  ) {
    return this.service.reorderScenarios(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Patch(':id/scenarios/:scenarioId')
  updateScenario(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('scenarioId', ParseUUIDPipe) scenarioId: string,
    @Body() dto: UpdateScenarioDto,
  ) {
    return this.service.updateScenario(store.tenantId, id, scenarioId, dto);
  }

  @AdminOnly()
  @Delete(':id/scenarios/:scenarioId')
  removeScenario(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('scenarioId', ParseUUIDPipe) scenarioId: string,
  ) {
    return this.service.removeScenario(store.tenantId, id, scenarioId);
  }
}
