import { Module } from '@nestjs/common';
import { CustomRolesController } from './custom-roles.controller';
import { CustomRolesService } from './custom-roles.service';

// Settings → Custom roles
@Module({
  controllers: [CustomRolesController],
  providers: [CustomRolesService],
})
export class CustomRolesModule {}
