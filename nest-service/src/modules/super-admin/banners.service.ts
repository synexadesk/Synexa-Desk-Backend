import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { CreateBannerDto, UpdateBannerDto } from './super-admin.dto';

const BANNER_VIEW = { id: true, message: true, level: true, active: true, starts_at: true, ends_at: true, created_at: true } as const;

/** Super Admin → Platform banners: a notice shown at the top of the app to every logged-in user */
@Injectable()
export class PlatformBannersService {
  constructor(private readonly db: DatabaseService) {}

  list() {
    return this.db.platform_banners.findMany({ select: BANNER_VIEW, orderBy: { created_at: 'desc' } });
  }

  create(dto: CreateBannerDto, userId: string) {
    return this.db.platform_banners.create({ data: { ...toDates(dto), message: dto.message, created_by: userId }, select: BANNER_VIEW });
  }

  update(id: string, dto: UpdateBannerDto) {
    return this.db.platform_banners.update({ where: { id }, data: toDates(dto), select: BANNER_VIEW });
  }

  async remove(id: string) {
    await this.db.platform_banners.delete({ where: { id } });
    return { ok: true };
  }

  /** The banners to show right now: switched on, and inside their start / end time */
  showing() {
    const now = new Date();
    return this.db.platform_banners.findMany({
      where: {
        active: true,
        AND: [{ OR: [{ starts_at: null }, { starts_at: { lte: now } }] }, { OR: [{ ends_at: null }, { ends_at: { gt: now } }] }],
      },
      select: { id: true, message: true, level: true },
      orderBy: { created_at: 'desc' },
    });
  }
}

// The API receives dates as text; the database wants real dates
function toDates({ starts_at, ends_at, ...rest }: UpdateBannerDto) {
  return {
    ...rest,
    ...(starts_at !== undefined && { starts_at: new Date(starts_at) }),
    ...(ends_at !== undefined && { ends_at: new Date(ends_at) }),
  };
}
