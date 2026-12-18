import { env } from '../../../config/env';
import { hmac } from '../../../common/security';
import { ChannelAdapter } from '../channel.types';
import { callApi, need } from './call-api';
import { fileKind } from './files';

const api = (token: string, method: string) => `${env.telegramApiUrl}/bot${token}/${method}`;

/**
 * The secret Telegram sends back in the X-Telegram-Bot-Api-Secret-Token header.
 * Made from the bot id + SECRETS_KEY, so nothing extra has to be saved.
 */
export const telegramWebhookSecret = (botId: string) => hmac('sha256', env.secretsKey, `telegram:${botId}`, 'hex');

/**
 * Telegram bot. The user gives: bot_token (from @BotFather).
 * We register the webhook ourselves: /webhooks/telegram/<bot id> (needs an https PUBLIC_URL).
 */
export const telegramAdapter: ChannelAdapter = {
  async connect(credentials) {
    need(credentials, ['bot_token']);
    const me = await callApi<{ result: { id: number; username: string } }>(api(credentials.bot_token, 'getMe'));
    const botId = String(me.result.id);
    const webhookUrl = `${env.publicUrl}/webhooks/telegram/${botId}`;

    let warning: string | undefined;
    if (env.publicUrl.startsWith('https://')) {
      await callApi(api(credentials.bot_token, 'setWebhook'), {
        method: 'POST',
        json: { url: webhookUrl, secret_token: telegramWebhookSecret(botId), allowed_updates: ['message'] },
      });
    } else {
      warning = 'Telegram needs an https PUBLIC_URL to send messages here. Set PUBLIC_URL and connect again.';
    }
    return { channelKey: botId, secrets: { bot_token: credentials.bot_token }, config: { bot: `@${me.result.username}` }, webhookUrl, warning };
  },

  // The bot id comes from the URL, so parse() gets it from the caller
  async parse(update: any & { botId: string }) {
    const m = update?.message;
    if (!m) return [{ channelKey: update.botId, messages: [], statuses: [] }];
    const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || m.from?.username;
    return [
      {
        channelKey: update.botId,
        statuses: [],
        messages: [
          {
            sourceId: String(m.chat.id),
            name,
            text: m.text ?? m.caption ?? '[attachment]',
            externalId: `${m.chat.id}:${m.message_id}`, // message_id is only unique inside one chat
          },
        ],
      },
    ];
  },

  async send(inbox, message) {
    const call = (method: string, json: object) =>
      callApi<{ result: { message_id: number } }>(api(inbox.secrets.bot_token, method), { method: 'POST', json: { chat_id: message.to, ...json } });

    // Files by link (Telegram downloads them); the text goes along as the first file's caption
    let firstId: number | undefined;
    for (const [i, file] of (message.attachments ?? []).entries()) {
      const caption = i === 0 && message.text ? { caption: message.text } : {};
      const answer = fileKind(file.contentType) === 'image' ? await call('sendPhoto', { photo: file.url, ...caption }) : await call('sendDocument', { document: file.url, ...caption });
      firstId ??= answer.result.message_id;
    }
    if (firstId === undefined) firstId = (await call('sendMessage', { text: message.text })).result.message_id;
    return { externalId: `${message.to}:${firstId}` };
  },
};
