import { PartialType } from '@nestjs/mapped-types';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { PageQuery } from '../../common/pagination';

// GET /companies?search=&page=
export class CompanyListQuery extends PageQuery {
  @IsOptional() @IsString()
  search?: string; // name or domain
}

// POST /companies
export class CreateCompanyDto {
  @IsString() @Length(1, 200)
  name: string;

  // Its website / email domain, e.g. "noorboutique.pk" (customers with that work email belong to it)
  @IsOptional() @Matches(/^$|^[a-z0-9.-]+\.[a-z]{2,}$/i, { message: 'domain: like noorboutique.pk' })
  domain?: string | null;
}

export class UpdateCompanyDto extends PartialType(CreateCompanyDto) {}
