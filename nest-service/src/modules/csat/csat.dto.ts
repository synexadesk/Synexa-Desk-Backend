import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

// POST /csat/:token — the customer's answer (1 = very unhappy … 5 = very happy)
export class RateDto {
  @IsInt() @Min(1) @Max(5)
  rating: number;

  @IsOptional() @IsString() @Length(0, 1000)
  comment?: string;
}
