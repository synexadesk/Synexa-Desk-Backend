import { Controller, Get, Module } from '@nestjs/common';
import { Public } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';

// GET /health → is the API up, and can it reach the database?
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get()
  async check() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: 'ok', database: 'ok', time: new Date().toISOString() };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
