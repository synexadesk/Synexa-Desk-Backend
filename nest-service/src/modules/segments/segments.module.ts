import { Module } from '@nestjs/common';
import { SegmentsController } from './segments.controller';
import { SegmentsService } from './segments.service';

// Contacts → Segments (saved contact filters)
@Module({
  controllers: [SegmentsController],
  providers: [SegmentsService],
})
export class SegmentsModule {}
