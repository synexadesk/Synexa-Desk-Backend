import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AdminOnly, NeedsPermission, Store, StoreContext } from '../../common/decorators';
import { CompanyListQuery, CreateCompanyDto, UpdateCompanyDto } from './companies.dto';
import { CompaniesService } from './companies.service';

@NeedsPermission('contact_manage') // custom roles need "Manage contacts"
@Controller('companies')
export class CompaniesController {
  constructor(private readonly companies: CompaniesService) {}

  /** GET /companies?search=&page= */
  @Get()
  list(@Store() store: StoreContext, @Query() query: CompanyListQuery) {
    return this.companies.list(store, query);
  }

  /** GET /companies/:id (with its contacts) */
  @Get(':id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.companies.get(store, id);
  }

  /** POST /companies  { name, domain } */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateCompanyDto) {
    return this.companies.create(store, dto);
  }

  /** PATCH /companies/:id */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCompanyDto) {
    return this.companies.update(store, id, dto);
  }

  /** DELETE /companies/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.companies.remove(store, id);
  }
}
