import { Module } from '@nestjs/common';
import { AiActionsModule } from '../ai-actions/ai-actions.module';
import { CaptainKnowledgeModule } from '../captain-knowledge/captain-knowledge.module';
import { ChannelsModule } from '../channels/channels.module';
import { ContactEmailsModule } from '../contact-emails/contact-emails.module';
import { LabelsModule } from '../labels/labels.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { InternalAiController, ServiceTokenGuard } from './internal-ai.controller';
import { InternalAiService } from './internal-ai.service';

@Module({
  imports: [AiActionsModule, ShopifyModule, LabelsModule, ChannelsModule, ContactEmailsModule, CaptainKnowledgeModule],
  controllers: [InternalAiController],
  providers: [InternalAiService, ServiceTokenGuard],
})
export class InternalAiModule {}
