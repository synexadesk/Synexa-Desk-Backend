import { Module } from '@nestjs/common';
import { TicketsModule } from '../tickets/tickets.module';
import { RetentionService } from './retention.service';
import { TimersService } from './timers.service';

// Background jobs that run every minute (SLA misses, auto-resolve) and once a day (deleting old finished chats)
@Module({
  imports: [TicketsModule], // AutoResolveService (FileStorage is global)
  providers: [TimersService, RetentionService],
})
export class TimersModule {}
