import { Global, Module } from '@nestjs/common';
import { AgentsGateway } from './agents.gateway';
import { RealtimeService } from './realtime.service';

// Global, so any service can call realtime.messageCreated(…) without importing this module
@Global()
@Module({
  providers: [RealtimeService, AgentsGateway],
  exports: [RealtimeService],
})
export class RealtimeModule {}
