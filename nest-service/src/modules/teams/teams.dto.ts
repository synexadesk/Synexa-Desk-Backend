import { PartialType } from '@nestjs/mapped-types';
import { IsArray, IsBoolean, IsOptional, IsString, Length } from 'class-validator';
import { IsId } from '../../common/is-id';

export class CreateTeamDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsOptional() @IsString()
  description?: string;

  @IsOptional() @IsBoolean()
  allow_auto_assign?: boolean;
}

export class UpdateTeamDto extends PartialType(CreateTeamDto) {}

// PUT /teams/:id/members — the full new list of agents in the team
export class SetTeamMembersDto {
  @IsArray() @IsId({ each: true })
  member_ids: string[];
}
