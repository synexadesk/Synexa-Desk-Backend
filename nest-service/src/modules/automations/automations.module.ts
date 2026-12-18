import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { CsatModule } from '../csat/csat.module';
import { AutomationsController } from './automations.controller';
import { AutomationsService } from './automations.service';
import { TicketActionsService } from './ticket-actions.service';

// Settings → Automation, and the actions runner that macros use too
@Module({
  imports: [ChannelsModule, CsatModule], // "send message" goes out through the channels; "resolve" sends the CSAT survey
  controllers: [AutomationsController],
  providers: [AutomationsService, TicketActionsService],
  exports: [TicketActionsService],
})
export class AutomationsModule {}
