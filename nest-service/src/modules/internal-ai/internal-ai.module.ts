import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { ContactEmailsModule } from '../contact-emails/contact-emails.module';
import { LabelsModule } from '../labels/labels.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { InternalAiController, ServiceTokenGuard } from './internal-ai.controller';
import { InternalAiService } from './internal-ai.service';

@Module({
  imports: [ShopifyModule, LabelsModule, ChannelsModule, ContactEmailsModule],
  controllers: [InternalAiController],
  providers: [InternalAiService, ServiceTokenGuard],
})
export class InternalAiModule {}
