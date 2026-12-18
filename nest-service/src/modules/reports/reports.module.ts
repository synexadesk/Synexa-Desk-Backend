import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

// Reports (counted in the database, nothing extra is stored)
@Module({
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
