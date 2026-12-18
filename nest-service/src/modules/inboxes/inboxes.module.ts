import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { InboxesController } from './inboxes.controller';
import { InboxesService } from './inboxes.service';

@Module({
  imports: [ChannelsModule],
  controllers: [InboxesController],
  providers: [InboxesService],
})
export class InboxesModule {}
