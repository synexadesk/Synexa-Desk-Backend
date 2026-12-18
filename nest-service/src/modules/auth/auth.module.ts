import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailLinksService } from './email-links.service';

@Module({
  controllers: [AuthController],
  providers: [AuthService, EmailLinksService],
  exports: [AuthService, EmailLinksService], // Super Admin: "Log in as"; Agents: invite emails
})
export class AuthModule {}
