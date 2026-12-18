import { Module } from '@nestjs/common';
import { CaptainAssistantsController } from './captain-assistants.controller';
import { CaptainAssistantsService } from './captain-assistants.service';
import { CaptainKnowledgeModule } from '../captain-knowledge/captain-knowledge.module';

@Module({
  imports: [CaptainKnowledgeModule], // deleting an assistant also removes its knowledge from the AI's index
  controllers: [CaptainAssistantsController],
  providers: [CaptainAssistantsService],
  exports: [CaptainAssistantsService],
})
export class CaptainAssistantsModule {}
