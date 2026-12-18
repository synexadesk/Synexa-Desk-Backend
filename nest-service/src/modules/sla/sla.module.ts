import { Global, Module } from '@nestjs/common';
import { SlaClockService } from './sla-clock.service';
import { SlaController } from './sla.controller';
import { SlaService } from './sla.service';

// SLA: the policies (Settings → SLA) and each ticket's clock.
// Global: tickets, messages and channels move the clock (reply → met, customer writes → next reply due).
@Global()
@Module({
  controllers: [SlaController],
  providers: [SlaService, SlaClockService],
  exports: [SlaClockService],
})
export class SlaModule {}
