import { Module } from '@nestjs/common';
import { CaptainModule } from '../captain/captain.module';
import { ChannelsModule } from '../channels/channels.module';
import { WidgetController } from './widget.controller';
import { WidgetGateway } from './widget.gateway';
import { WidgetService } from './widget.service';

// The chat widget for websites and Shopify (the script itself is public/widget.js)
@Module({
  imports: [ChannelsModule, CaptainModule],
  controllers: [WidgetController],
  providers: [WidgetService, WidgetGateway],
})
export class WidgetModule {}
