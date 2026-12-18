import { Type } from 'class-transformer';
import { IsOptional, IsString, Length, ValidateNested } from 'class-validator';
import { IsId } from '../../common/is-id';

// Which contacts are in the segment. Empty = no limit on that field.
export class SegmentFilterDto {
  @IsOptional() @IsString() @Length(0, 100)
  label?: string; // label title, e.g. "vip"

  @IsOptional() @IsString() @Length(0, 100)
  city?: string;

  @IsOptional() @IsId()
  company_id?: string;
}

// POST /segments  { name, filter: { label, city, company_id } }
export class CreateSegmentDto {
  @IsString() @Length(1, 100)
  name: string;

  @ValidateNested() @Type(() => SegmentFilterDto)
  filter: SegmentFilterDto;
}
