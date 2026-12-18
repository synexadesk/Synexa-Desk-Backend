import { BadRequestException, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AdminOnly, Public, Store, StoreContext } from '../../common/decorators';
import { env } from '../../config/env';
import { EmailSignInService, isMailProvider, readState } from './email-sign-in.service';

@Controller()
export class EmailSignInController {
  constructor(private readonly signIn: EmailSignInService) {}

  /** POST /inboxes/:id/email-sign-in/:provider  (google | microsoft) → { url } of the provider's sign-in page */
  @AdminOnly()
  @Post('inboxes/:id/email-sign-in/:provider')
  start(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) inboxId: string, @Param('provider') provider: string) {
    if (!isMailProvider(provider)) throw new BadRequestException('provider must be google or microsoft');
    return this.signIn.signInUrl(store, inboxId, provider);
  }

  /**
   * GET /oauth/email/callback?code=…&state=… — Google / Microsoft send the admin back here.
   * No login: the signed "state" says which store and inbox. Always goes back to the inbox's settings page.
   */
  @Public()
  @Get('oauth/email/callback')
  async callback(@Query() query: Record<string, string>, @Res() res: Response) {
    const inboxId = query.state ? readState(query.state)?.inboxId : undefined;
    if (!query.code) return backToInbox(res, inboxId, { sign_in_error: query.error_description || 'Access was not allowed' });
    try {
      const { email } = await this.signIn.finish(query.code, query.state ?? '');
      return backToInbox(res, inboxId, { signed_in: email });
    } catch (e) {
      return backToInbox(res, inboxId, { sign_in_error: e instanceof Error ? e.message : 'Sign-in failed' });
    }
  }
}

/** After a sign-in (Google / Microsoft / TikTok): back to the inbox's Configuration tab, which shows the result */
export function backToInbox(res: Response, inboxId: string | undefined, result: { signed_in: string } | { sign_in_error: string }) {
  res.redirect(`${env.appUrl}/settings/inboxes/${inboxId ?? ''}?${new URLSearchParams({ tab: 'configuration', ...result })}`);
}
