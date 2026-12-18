import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';

// Comment to review (social post comments). The webhook (webhooks module) hands new comments to CommentsService.
@Module({
  imports: [ChannelsModule], // InboundService.findInbox: which store owns this Instagram account / page
  controllers: [CommentsController],
  providers: [CommentsService],
  exports: [CommentsService],
})
export class CommentsModule {}
