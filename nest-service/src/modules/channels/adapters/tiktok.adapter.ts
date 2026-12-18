import { BadRequestException } from '@nestjs/common';
import { readStoredFile } from '../../../common/file-storage';
import { hmac, sameSignature } from '../../../common/security';
import { ChannelAdapter, IncomingMessage, ParsedWebhook } from '../channel.types';
import { fileKind, textWithLinks } from './files';

/**
 * TikTok direct messages (TikTok Business Messaging API) — the same API Chatwoot uses.
 *   Connect: "Sign in with TikTok" (tiktok.service.ts), not keys typed by hand.
 *   In:  POST /webhooks/tiktok — one address for every account of our TikTok app, signed with the app secret.
 *   Out: business/message/send (text, or a picture uploaded first). Other files go as links.
 * The customer's id is TikTok's conversation id: that is what a reply is sent to.
 * Every answer looks like { code: 0, message, data }; any other code is an error.
 */

/** What OmniDesk asks the TikTok account for (read + send messages, and the account's name) */
export const TIKTOK_SCOPES = ['user.info.basic', 'user.info.username', 'user.info.profile', 'message.list.read', 'message.list.send', 'message.list.manage'];

export interface TiktokApp {
  appId: string;
  appSecret: string;
  apiUrl: string; // e.g. https://business-api.tiktok.com/open_api/v1.3
}

/** TikTok signs each webhook: Tiktok-Signature: t=<seconds>,s=<HMAC-SHA256(app secret, "<t>.<raw body>")> */
export function tiktokSignatureIsRight(appSecret: string, rawBody: Buffer, header?: string) {
  const parts = Object.fromEntries((header ?? '').split(',').map((part) => part.split('=')));
  const sentAt = Number(parts.t);
  if (!sentAt || !parts.s) return false;
  if (Math.abs(Date.now() / 1000 - sentAt) > 5 * 60) return false; // an old (replayed) call
  return sameSignature(parts.s, hmac('sha256', appSecret, `${sentAt}.${rawBody.toString()}`, 'hex'));
}

// ---------- Calling TikTok ----------

async function tiktokCall<T>(url: string, options: { token?: string; json?: object; query?: Record<string, string>; form?: FormData } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.token) headers['access-token'] = options.token;
  if (options.json) headers['content-type'] = 'application/json';
  const fullUrl = options.query ? `${url}?${new URLSearchParams(options.query)}` : url;
  const body = options.json ? JSON.stringify(options.json) : options.form;

  const response = await fetch(fullUrl, { method: body ? 'POST' : 'GET', headers, body, signal: AbortSignal.timeout(20_000) });
  const answer = (await response.json().catch(() => ({}))) as { code?: number; message?: string; data?: T };
  if (!response.ok || answer.code !== 0) throw new Error(`TikTok said: ${answer.message ?? `error ${response.status}`}`);
  return answer.data as T;
}

interface TokenData {
  open_id?: string;
  scope?: string;
  access_token: string;
  refresh_token: string;
  expires_in: number; // seconds (about 1 day)
  refresh_token_expires_in: number; // seconds (about 1 year)
}

/** What we keep (encrypted) for a TikTok inbox */
export const toTiktokSecrets = (tokens: TokenData) => ({
  access_token: tokens.access_token,
  refresh_token: tokens.refresh_token,
  expires_at: String(Date.now() + tokens.expires_in * 1000),
  refresh_expires_at: String(Date.now() + tokens.refresh_token_expires_in * 1000),
});

/** After sign-in: the code → the account's id + tokens */
export async function exchangeTiktokCode(app: TiktokApp, code: string, redirectUri: string) {
  const data = await tiktokCall<TokenData>(`${app.apiUrl}/tt_user/oauth2/token/`, {
    json: { client_id: app.appId, client_secret: app.appSecret, grant_type: 'authorization_code', auth_code: code, redirect_uri: redirectUri },
  });
  return { businessId: String(data.open_id), scopes: (data.scope ?? '').split(','), secrets: toTiktokSecrets(data) };
}

/** A new access token from the refresh token (TikTok gives a new refresh token too) */
export async function refreshTiktokTokens(app: TiktokApp, refreshToken: string) {
  const data = await tiktokCall<TokenData>(`${app.apiUrl}/tt_user/oauth2/refresh_token/`, {
    json: { client_id: app.appId, client_secret: app.appSecret, grant_type: 'refresh_token', refresh_token: refreshToken },
  });
  return toTiktokSecrets(data);
}

export function tiktokAccount(app: TiktokApp, businessId: string, token: string) {
  return tiktokCall<{ username: string; display_name?: string }>(`${app.apiUrl}/business/get/`, {
    token,
    query: { business_id: businessId, fields: JSON.stringify(['username', 'display_name', 'profile_image']) },
  });
}

/** TikTok sends the messages of all accounts to ONE address per app: tell it ours */
export function setTiktokWebhook(app: TiktokApp, callbackUrl: string) {
  return tiktokCall(`${app.apiUrl}/business/webhook/update/`, {
    json: { app_id: app.appId, secret: app.appSecret, event_type: 'DIRECT_MESSAGE', callback_url: callbackUrl },
  });
}

/** A customer's picture: ask TikTok for its download link, then download it */
export async function downloadTiktokMedia(app: TiktokApp, businessId: string, token: string, media: { conversationId: string; messageId: string; mediaId: string }) {
  const { download_url } = await tiktokCall<{ download_url: string }>(`${app.apiUrl}/business/message/media/download/`, {
    token,
    json: { business_id: businessId, conversation_id: media.conversationId, message_id: media.messageId, media_id: media.mediaId, media_type: 'IMAGE' },
  });
  const response = await fetch(download_url, { headers: { 'x-user': token }, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`The TikTok picture could not be downloaded (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

// ---------- The adapter ----------

export const tiktokAdapter: ChannelAdapter = {
  async connect() {
    throw new BadRequestException('For TikTok, use "Sign in with TikTok" (POST /inboxes/:id/tiktok-sign-in)');
  },

  // { event, user_openid: <the business account>, content: "<JSON text>" }
  async parse(body) {
    const businessId = String(body?.user_openid ?? '');
    const content = typeof body?.content === 'string' ? JSON.parse(body.content) : (body?.content ?? {});
    const group: ParsedWebhook = { channelKey: businessId, messages: [], statuses: [], reads: [] };

    // A customer wrote to the business
    if (body?.event === 'im_receive_msg' && String(content.to_user?.id) === businessId) {
      group.messages.push(toIncoming(content));
    }
    // The customer read the chat (up to this time)
    if (body?.event === 'im_mark_read_msg' && String(content.from_user?.id) !== businessId && content.read?.last_read_timestamp) {
      group.reads!.push({ sourceId: String(content.conversation_id), until: new Date(Number(content.read.last_read_timestamp)) });
    }
    // im_send_msg = a copy of what the business sent (from OmniDesk, or the TikTok app itself): not saved again
    return [group];
  },

  // inbox.config.apiUrl and a fresh access token are added by OutboundService (from TiktokService)
  async send(inbox, message) {
    const apiUrl = String(inbox.config.apiUrl);
    const token = inbox.secrets.access_token;
    const sendOne = async (content: object) => {
      const data = await tiktokCall<{ message: { message_id: string } }>(`${apiUrl}/business/message/send/`, {
        token,
        json: { business_id: inbox.channelKey, recipient_type: 'CONVERSATION', recipient: message.to, ...content },
      });
      return data.message.message_id;
    };

    let firstId: string | undefined;
    const files = message.attachments ?? [];
    // Pictures: uploaded to TikTok first, then sent as a picture message
    for (const picture of files.filter((f) => fileKind(f.contentType) === 'image')) {
      const form = new FormData();
      form.append('business_id', inbox.channelKey);
      form.append('media_type', 'IMAGE');
      form.append('file', new Blob([await readStoredFile(picture.storageKey)], { type: picture.contentType }), picture.name);
      const { media_id } = await tiktokCall<{ media_id: string }>(`${apiUrl}/business/message/media/upload/`, { token, form });
      const id = await sendOne({ message_type: 'IMAGE', image: { media_id } });
      firstId ??= id;
    }
    // The text, with a link to any other file (TikTok only takes pictures)
    const text = textWithLinks(message.text, files.filter((f) => fileKind(f.contentType) !== 'image'));
    if (text) {
      const id = await sendOne({ message_type: 'TEXT', text: { body: text } });
      firstId ??= id;
    }
    return { externalId: firstId };
  },
};

function toIncoming(content: any): IncomingMessage {
  const type = content.type;
  const text =
    type === 'text' ? String(content.text?.body ?? '')
    : type === 'share_post' ? `Shared a TikTok post: ${content.share_post?.embed_url ?? ''}`
    : `[${type}]`;
  return {
    sourceId: String(content.conversation_id),
    name: content.from ? `@${content.from}` : undefined,
    text,
    externalId: content.message_id ? String(content.message_id) : undefined,
    // A picture: downloaded later by TiktokService.downloadMedia (it needs the account's token)
    ...(type === 'image' && content.image?.media_id
      ? { attachments: [{ type: 'image', url: `tiktok-media:${content.conversation_id}:${content.message_id}:${content.image.media_id}` }] }
      : {}),
  };
}
