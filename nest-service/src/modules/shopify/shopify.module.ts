import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { TicketsModule } from '../tickets/tickets.module';
import { ContactEmailsModule } from '../contact-emails/contact-emails.module';
import { ShopifyActionsService } from './shopify-actions.service';
import { AddressFromChatService } from './address-from-chat.service';
import { OrderToolsService } from './order-tools.service';
import { ShopifyController } from './shopify.controller';
import { ShopifyPrivacyService } from './shopify-privacy.service';
import { ShopifyService } from './shopify.service';

@Module({
  imports: [AuditLogsModule, ContactEmailsModule, TicketsModule], // TicketsModule: the customer is told in the chat what was done
  controllers: [ShopifyController],
  providers: [ShopifyService, ShopifyPrivacyService, ShopifyActionsService, OrderToolsService, AddressFromChatService],
  exports: [ShopifyService, ShopifyActionsService, OrderToolsService], // webhooks use the first; macros use the others
})
export class ShopifyModule {}
