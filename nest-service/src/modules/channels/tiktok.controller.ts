import { Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AdminOnly, Public, Store, StoreContext } from '../../common/decorators';
import { backToInbox } from './email-sign-in.controller';
import { readTiktokState, TiktokService } from './tiktok.service';

@Controller()
export class TiktokController {
  constructor(private readonly tiktok: TiktokService) {}

  /** POST /inboxes/:id/tiktok-sign-in → { url } of TikTok's sign-in page */
  @AdminOnly()
  @Post('inboxes/:id/tiktok-sign-in')
  start(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) inboxId: string) {
    return this.tiktok.signInUrl(store, inboxId);
  }

  /** GET /oauth/tiktok/callback?code=…&state=… — TikTok sends the admin back here (no login: the signed state says which inbox) */
  @Public()
  @Get('oauth/tiktok/callback')
  async callback(@Query() query: Record<string, string>, @Res() res: Response) {
    const inboxId = query.state ? readTiktokState(query.state)?.inboxId : undefined;
    if (!query.code) return backToInbox(res, inboxId, { sign_in_error: query.error_description || 'Access was not allowed' });
    try {
      const { username } = await this.tiktok.finish(query.code, query.state ?? '');
      return backToInbox(res, inboxId, { signed_in: username });
    } catch (e) {
      return backToInbox(res, inboxId, { sign_in_error: e instanceof Error ? e.message : 'Sign-in failed' });
    }
  }
}
