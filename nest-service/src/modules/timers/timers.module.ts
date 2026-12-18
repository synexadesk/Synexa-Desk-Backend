import { Module } from '@nestjs/common';
import { TicketsModule } from '../tickets/tickets.module';
import { TimersService } from './timers.service';

// Background jobs that run every minute (SLA misses, auto-resolve)
@Module({
  imports: [TicketsModule], // AutoResolveService
  providers: [TimersService],
})
export class TimersModule {}
