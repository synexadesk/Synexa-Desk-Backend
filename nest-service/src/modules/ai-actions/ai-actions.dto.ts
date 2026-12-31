import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { IsId } from '../../common/is-id';

export const AI_ACTIONS = ['cancel_order', 'refund_order'] as const;
export type AiAction = (typeof AI_ACTIONS)[number];

/** POST /internal/ai/propose-action — the AI suggests an order action (nothing happens until a person approves) */
export class InternalProposeActionDto {
  @IsId()
  store_id!: string;

  @IsId()
  ticket_id!: string;

  @IsIn(AI_ACTIONS)
  action!: AiAction;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  order_number!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  email?: string;

  /** refund only: a part of the order total. Left out = the whole order */
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  amount?: number;

  @IsString()
  @MaxLength(300)
  reason!: string;
}

export class ProposalsQueryDto {
  @IsId()
  ticket_id!: string;
}
