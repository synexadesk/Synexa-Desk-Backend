import { Module } from '@nestjs/common';
import { ChatEmailService } from './chat-email.service';
import { ConnectService } from './connect.service';
import { EmailSignInController } from './email-sign-in.controller';
import { EmailSignInService } from './email-sign-in.service';
import { TiktokController } from './tiktok.controller';
import { TiktokService } from './tiktok.service';
import { InboundService } from './inbound.service';
import { OutboundService } from './outbound.service';

/**
 * Channels = the bridge between OmniDesk and WhatsApp, Instagram, Messenger, Email, SMS, Telegram and the widget.
 *   InboundService   customer message → customer + ticket + message
 *   OutboundService  agent reply → the customer's channel
 *   ConnectService   Settings → Inboxes → Connect (keys saved encrypted)
 *   ChatEmailService chat replies the website customer missed → their email ("Continue chats by email")
 *   EmailSignInService  Gmail / Outlook: "Sign in with Google / Microsoft" for email inboxes
 *   TiktokService    TikTok: "Sign in with TikTok" + keeping its access token fresh
 *   adapters/        one small file per provider
 */
@Module({
  controllers: [EmailSignInController, TiktokController],
  providers: [InboundService, OutboundService, ChatEmailService, ConnectService, EmailSignInService, TiktokService],
  exports: [InboundService, OutboundService, ConnectService, EmailSignInService, TiktokService],
})
export class ChannelsModule {}
