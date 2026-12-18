import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentUser, LoggedInUser, NoStore, SuperAdminOnly } from '../../common/decorators';
import { PlatformBannersService } from './banners.service';
import { CreateBannerDto, UpdateBannerDto } from './super-admin.dto';

@SuperAdminOnly()
@Controller('super-admin/banners')
export class SuperAdminBannersController {
  constructor(private readonly banners: PlatformBannersService) {}

  /** GET /super-admin/banners — all banners (also switched-off ones) */
  @Get()
  list() {
    return this.banners.list();
  }

  /** POST /super-admin/banners  { message, level?, active?, starts_at?, ends_at? } */
  @Post()
  create(@Body() dto: CreateBannerDto, @CurrentUser() me: LoggedInUser) {
    return this.banners.create(dto, me.userId);
  }

  /** PATCH /super-admin/banners/:id */
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBannerDto) {
    return this.banners.update(id, dto);
  }

  /** DELETE /super-admin/banners/:id */
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.banners.remove(id);
  }
}

/** What every logged-in person sees at the top of the app (no store needed) */
@NoStore()
@Controller('platform-banners')
export class PlatformBannersController {
  constructor(private readonly banners: PlatformBannersService) {}

  /** GET /platform-banners → banners showing right now */
  @Get()
  showing() {
    return this.banners.showing();
  }
}
