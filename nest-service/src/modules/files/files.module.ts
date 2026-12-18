import { Module } from '@nestjs/common';
import { FilesController } from './files.controller';

// Attachments by their signed link (saving them: common/file-storage.ts)
@Module({ controllers: [FilesController] })
export class FilesModule {}
