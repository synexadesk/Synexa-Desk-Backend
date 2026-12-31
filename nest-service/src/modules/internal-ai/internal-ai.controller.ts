import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  HttpCode,
  Injectable,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { AiActionsService } from '../ai-actions/ai-actions.service';
import { InternalProposeActionDto } from '../ai-actions/ai-actions.dto';
import { Public } from '../../common/decorators';
import { sameSignature } from '../../common/security';
import { env } from '../../config/env';
import {
  InternalContactsDto,
  InternalDefaultEmailDto,
  InternalFindOrderDto,
  InternalHandoffDto,
  InternalKnowledgeSearchDto,
  InternalLabelsDto,
  InternalToolRunDto,
} from './internal-ai.dto';
import { InternalAiService } from './internal-ai.service';
import { KnowledgeSyncService } from '../captain-knowledge/knowledge-sync';

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const token = request.headers['x-service-token'];
    const provided = typeof token === 'string' ? token : undefined;
    if (!env.serviceToken || !sameSignature(provided, env.serviceToken)) {
      throw new UnauthorizedException('Invalid service token');
    }
    return true;
  }
}

@Public()
@UseGuards(ServiceTokenGuard)
@Controller('internal/ai')
export class InternalAiController {
  constructor(
    private readonly internalAi: InternalAiService,
    private readonly actions: AiActionsService,
    private readonly knowledge: KnowledgeSyncService,
  ) {}

  /** v2: hybrid knowledge / scenario search for one assistant, inside the store's row-level security */
  @Post('knowledge/search')
  @HttpCode(200)
  async searchKnowledge(@Body() dto: InternalKnowledgeSearchDto) {
    const results = await this.knowledge.hybridSearch(dto.store_id, {
      assistantId: dto.assistant_id,
      query: dto.query,
      embedding: dto.embedding,
      kinds: dto.kinds ?? ['faq', 'document'],
      topK: dto.top_k ?? 5,
    });
    return { results };
  }

  @Post('find-order')
  @HttpCode(200)
  findOrder(@Body() dto: InternalFindOrderDto) {
    return this.internalAi.findOrder(dto);
  }

  @Post('propose-action')
  @HttpCode(200)
  proposeAction(@Body() dto: InternalProposeActionDto) {
    return this.actions.propose(dto);
  }

  @Post('default-email')
  @HttpCode(200)
  setDefaultEmail(@Body() dto: InternalDefaultEmailDto) {
    return this.internalAi.setDefaultEmail(dto);
  }

  @Post('contacts')
  @HttpCode(200)
  getContact(@Body() dto: InternalContactsDto) {
    return this.internalAi.getContact(dto);
  }

  @Post('labels')
  @HttpCode(200)
  addLabel(@Body() dto: InternalLabelsDto) {
    return this.internalAi.addLabel(dto);
  }

  @Post('handoff')
  @HttpCode(200)
  handoff(@Body() dto: InternalHandoffDto) {
    return this.internalAi.handoff(dto);
  }

  @Post('tools/run')
  @HttpCode(200)
  runTool(@Body() dto: InternalToolRunDto) {
    return this.internalAi.runStoreTool(dto);
  }
}
