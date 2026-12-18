import { Module } from '@nestjs/common';
import { CaptainKnowledgeController } from './captain-knowledge.controller';
import { CaptainKnowledgeService } from './captain-knowledge.service';
import { KnowledgeSyncService } from './knowledge-sync';

@Module({
  controllers: [CaptainKnowledgeController],
  providers: [CaptainKnowledgeService, KnowledgeSyncService],
  exports: [CaptainKnowledgeService, KnowledgeSyncService],
})
export class CaptainKnowledgeModule {}
