import { Module } from '@nestjs/common';
import { ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';

// Profile settings (the person who is logged in)
@Module({
  controllers: [ProfileController],
  providers: [ProfileService],
})
export class ProfileModule {}
