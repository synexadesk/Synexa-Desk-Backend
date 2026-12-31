import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { CsatModule } from '../csat/csat.module';
import { CaptainController } from './captain.controller';
import { CaptainResultHandler } from './captain-result';
import { CaptainService } from './captain.service';
import { EmailTriage } from './email-triage';
import { TicketPriority } from './ticket-priority';

@Module({
  imports: [ChannelsModule, CsatModule],
  controllers: [CaptainController],
  providers: [CaptainService, CaptainResultHandler, EmailTriage, TicketPriority],
  exports: [CaptainService],
})
export class CaptainModule {}
