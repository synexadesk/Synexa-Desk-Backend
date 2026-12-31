import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AccessLogInterceptor } from './access-log.interceptor';
import { AuditInterceptor } from './audit.interceptor';
import { AuditLogsController } from './audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';

// Settings → Audit logs. One interceptor writes settings changes down, the other writes who opened a customer's personal data (the access log).
@Module({
  controllers: [AuditLogsController],
  providers: [AuditLogsService, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }, { provide: APP_INTERCEPTOR, useClass: AccessLogInterceptor }],
  exports: [AuditLogsService], // the Shopify order actions write their own lines
})
export class AuditLogsModule {}
