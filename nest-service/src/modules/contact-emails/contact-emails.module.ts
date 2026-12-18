import { Module } from '@nestjs/common';
import { ContactEmailsService } from './contact-emails.service';

@Module({
  providers: [ContactEmailsService],
  exports: [ContactEmailsService],
})
export class ContactEmailsModule {}
