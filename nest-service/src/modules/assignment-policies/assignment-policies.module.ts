import { Module } from '@nestjs/common';
import { AssignmentPoliciesController } from './assignment-policies.controller';
import { AssignmentPoliciesService } from './assignment-policies.service';

// Settings → Agent assignment
@Module({
  controllers: [AssignmentPoliciesController],
  providers: [AssignmentPoliciesService],
})
export class AssignmentPoliciesModule {}
