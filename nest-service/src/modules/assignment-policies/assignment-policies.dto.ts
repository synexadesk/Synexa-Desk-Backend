import { PartialType } from '@nestjs/mapped-types';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { IsId } from '../../common/is-id';

// POST /assignment-policies
export class CreateAssignmentPolicyDto {
  @IsString() @Length(1, 100)
  name: string;

  // round_robin = agents take turns; balanced = the agent with the fewest open tickets first
  @IsIn(['round_robin', 'balanced'])
  method: 'round_robin' | 'balanced';

  // An agent with this many open tickets gets no new ones
  @IsOptional() @IsInt() @Min(1) @Max(100)
  agent_capacity?: number;

  @IsOptional() @IsBoolean()
  enabled?: boolean;

  // The inboxes that use it (an inbox has one policy: adding it here moves it from another policy)
  @IsOptional() @IsArray() @IsId({ each: true })
  inbox_ids?: string[];
}

export class UpdateAssignmentPolicyDto extends PartialType(CreateAssignmentPolicyDto) {}
