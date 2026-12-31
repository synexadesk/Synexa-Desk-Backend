import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailLinksService } from './email-links.service';

@Module({
  imports: [ChannelsModule], // the invite email goes out through the store's own email inbox
  controllers: [AuthController],
  providers: [AuthService, EmailLinksService],
  exports: [AuthService, EmailLinksService], // Super Admin: "Log in as"; Agents: invite emails
})
export class AuthModule {}
