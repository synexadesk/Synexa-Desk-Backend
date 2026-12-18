import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditInterceptor } from './audit.interceptor';
import { AuditLogsController } from './audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';

// Settings → Audit logs. The interceptor watches every request and writes settings changes down.
@Module({
  controllers: [AuditLogsController],
  providers: [AuditLogsService, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
  exports: [AuditLogsService], // the Shopify order actions write their own lines
})
export class AuditLogsModule {}
