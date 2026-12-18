import { Module } from '@nestjs/common';
import { CaptainToolsController } from './captain-tools.controller';
import { CaptainToolsService } from './captain-tools.service';

@Module({
  controllers: [CaptainToolsController],
  providers: [CaptainToolsService],
  exports: [CaptainToolsService],
})
export class CaptainToolsModule {}
