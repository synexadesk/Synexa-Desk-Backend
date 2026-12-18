import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { IsId } from '../../common/is-id';
import { AVAILABILITY, ROLES } from '../../common/values';

// POST /agents — invite someone to this store
export class InviteAgentDto {
  @IsString() @Length(1, 100)
  name: string;

  @IsEmail()
  email: string;

  @IsOptional() @IsIn(ROLES)
  role?: (typeof ROLES)[number];

  @IsOptional() @IsId()
  custom_role_id?: string; // Settings → Custom roles (only for the "agent" role)
}

// PATCH /agents/:id — what an administrator can change
export class UpdateAgentDto {
  @IsOptional() @IsIn(ROLES)
  role?: (typeof ROLES)[number];

  @IsOptional() @IsId()
  custom_role_id?: string | null; // null = no custom role (the plain role's rules)

  @IsOptional() @IsBoolean()
  accepts_new_tickets?: boolean;
}

// PATCH /agents/me — what everyone can change about themselves
export class UpdateMyStatusDto {
  @IsOptional() @IsIn(AVAILABILITY)
  availability?: (typeof AVAILABILITY)[number];

  @IsOptional() @IsBoolean()
  accepts_new_tickets?: boolean;
}
