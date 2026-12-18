import { env } from '../../../config/env';
import { hmac, sameSignature } from '../../../common/security';
import { ChannelAdapter, IncomingMessage } from '../channel.types';
import { callApi, need } from './call-api';
import { fileKind, OutgoingFile, textWithLinks } from './files';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const api = (path: string) => `${env.lineApiUrl}/v2/bot/${path}`;

/** LINE signs each webhook: X-Line-Signature = base64(HMAC-SHA256(channel secret, raw body)) */
export const lineSignatureIsRight = (channelSecret: string, rawBody: Buffer, signature?: string) =>
  sameSignature(signature, hmac('sha256', channelSecret, rawBody, 'base64'));

/**
 * LINE Official Account (Messaging API).
 * The user gives: channel_secret + channel_access_token (LINE Developers console → the channel).
 * Webhook: /webhooks/line, pasted once in the LINE console. LINE puts the bot's id in "destination".
 */
export const lineAdapter: ChannelAdapter = {
  async connect(credentials) {
    need(credentials, ['channel_secret', 'channel_access_token']);
    const bot = await callApi<{ userId: string; basicId: string; displayName: string }>(api('info'), { headers: bearer(credentials.channel_access_token) });
    return {
      channelKey: bot.userId,
      secrets: { channel_secret: credentials.channel_secret, channel_access_token: credentials.channel_access_token },
      config: { account: bot.displayName, basicId: bot.basicId },
      webhookUrl: `${env.publicUrl}/webhooks/line`,
    };
  },

  async parse(body) {
    const messages: IncomingMessage[] = [];
    for (const event of body?.events ?? []) {
      if (event.type !== 'message' || !event.source?.userId) continue;
      const m = event.message ?? {};
      messages.push({
        sourceId: event.source.userId,
        name: `LINE user ${String(event.source.userId).slice(-4)}`,
        text: m.type === 'text' ? m.text : `[${m.type}]`,
        externalId: m.id,
      });
    }
    return [{ channelKey: String(body?.destination ?? ''), messages, statuses: [] }];
  },

  async send(inbox, message) {
    const answer = await callApi<{ sentMessages?: { id: string }[] }>(api('message/push'), {
      method: 'POST',
      headers: bearer(inbox.secrets.channel_access_token),
      json: { to: message.to, messages: lineMessages(message.text, message.attachments ?? []) },
    });
    return { externalId: answer.sentMessages?.[0]?.id };
  },
};

// LINE shows images itself; anything else is a link in the text (at most 5 messages per push)
function lineMessages(text: string, files: OutgoingFile[]) {
  const images = files.filter((f) => fileKind(f.contentType) === 'image');
  const others = files.filter((f) => fileKind(f.contentType) !== 'image');
  const words = textWithLinks(text, others);
  return [
    ...images.map((f) => ({ type: 'image', originalContentUrl: f.url, previewImageUrl: f.url })),
    ...(words ? [{ type: 'text', text: words }] : []),
  ].slice(0, 5);
}
