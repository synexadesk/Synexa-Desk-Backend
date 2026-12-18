import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../common/decorators';
import { FileStorage, keyFromToken } from '../../common/file-storage';
import { UUID_PATTERN } from '../../common/values';
import { DatabaseService } from '../../database/database.service';

// These open in the browser; anything else is always downloaded (an .html file must never run on our address)
const SHOW_IN_BROWSER = /^(image\/(?!svg)|video\/|audio\/)|^application\/pdf$/; // never SVG: it can contain scripts

@Controller('files')
export class FilesController {
  constructor(
    private readonly storage: FileStorage,
    private readonly db: DatabaseService,
  ) {}

  /** GET /files/:token — an attachment by its signed link (no login: the link is the key, and it stops working after 7 days) */
  @Public()
  @Get(':token')
  async download(@Param('token') token: string, @Res() res: Response) {
    const key = keyFromToken(token);
    const tenantId = key?.split('/')[0] ?? '';
    if (!key || !UUID_PATTERN.test(tenantId)) throw new NotFoundException('This link does not work any more');

    const file = await this.db.forTenant(tenantId, (tx) => tx.message_attachments.findFirst({ where: { storage_key: key } }));
    if (!file) throw new NotFoundException('File not found');
    const bytes = await this.storage.read(key);

    const disposition = SHOW_IN_BROWSER.test(file.content_type) ? 'inline' : 'attachment';
    res.setHeader('content-type', file.content_type);
    res.setHeader('content-disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(file.file_name)}`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cache-control', 'private, max-age=3600');
    res.send(bytes);
  }
}
