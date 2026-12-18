import { Module } from '@nestjs/common';
import { AutomationsModule } from '../automations/automations.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { MacrosController } from './macros.controller';
import { MacrosService } from './macros.service';

// Macros (one-click actions on a ticket)
@Module({
  imports: [AutomationsModule, ShopifyModule], // TicketActionsService runs the actions; the Shopify ones are done first
  controllers: [MacrosController],
  providers: [MacrosService],
})
export class MacrosModule {}
