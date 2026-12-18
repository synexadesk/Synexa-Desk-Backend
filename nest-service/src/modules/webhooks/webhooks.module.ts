import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { CommentsModule } from '../comments/comments.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { EmailPollerService } from './email-poller.service';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';

// Everything providers send us: webhooks + emails read over IMAP
@Module({
  imports: [ChannelsModule, ShopifyModule, CommentsModule],
  controllers: [WebhooksController],
  providers: [WebhooksService, EmailPollerService],
})
export class WebhooksModule {}
