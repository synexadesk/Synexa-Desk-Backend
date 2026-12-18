import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { CsatController } from './csat.controller';
import { CsatService } from './csat.service';

// CSAT surveys: sent when a ticket is solved, answered on a public page
@Module({
  imports: [ChannelsModule], // the survey link goes out through the ticket's channel
  controllers: [CsatController],
  providers: [CsatService],
  exports: [CsatService],
})
export class CsatModule {}
