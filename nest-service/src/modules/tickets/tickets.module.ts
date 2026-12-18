import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { CsatModule } from '../csat/csat.module';
import { AutoResolveService } from './auto-resolve.service';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';

// Tickets and the messages inside them
@Module({
  imports: [ChannelsModule, CsatModule], // replies go out through the channels; "solved" sends the CSAT survey
  controllers: [TicketsController, MessagesController],
  providers: [TicketsService, MessagesService, AutoResolveService],
  exports: [AutoResolveService, MessagesService], // the timers run the first; Shopify order actions answer the customer with the second
})
export class TicketsModule {}
