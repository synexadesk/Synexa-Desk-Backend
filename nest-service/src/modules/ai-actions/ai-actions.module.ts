import { Module } from '@nestjs/common';
import { ContactEmailsModule } from '../contact-emails/contact-emails.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { AiActionsController } from './ai-actions.controller';
import { AiActionsService } from './ai-actions.service';

@Module({
  imports: [ShopifyModule, ContactEmailsModule],
  controllers: [AiActionsController],
  providers: [AiActionsService],
  exports: [AiActionsService],
})
export class AiActionsModule {}
