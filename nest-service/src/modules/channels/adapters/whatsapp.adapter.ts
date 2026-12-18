import { env } from '../../../config/env';
import { ChannelAdapter, IncomingMessage, ParsedWebhook, StatusUpdate } from '../channel.types';
import { callApi, need } from './call-api';
import { fileKind } from './files';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * WhatsApp Cloud API (Meta).
 * The user gives: phone_number_id, access_token (and optionally business_account_id).
 * Webhook: one URL for the whole Meta app (/webhooks/whatsapp), set once in the Meta dashboard.
 */
export const whatsappAdapter: ChannelAdapter = {
  replyWindowHours: 24, // after 24 hours only approved templates may be sent

  async connect(credentials) {
    need(credentials, ['phone_number_id', 'access_token']);
    const number = await callApi<{ display_phone_number: string; verified_name: string }>(
      `${env.metaGraphUrl}/${credentials.phone_number_id}?fields=display_phone_number,verified_name`,
      { headers: bearer(credentials.access_token) },
    );
    return {
      channelKey: credentials.phone_number_id,
      secrets: { access_token: credentials.access_token },
      config: {
        phoneNumber: number.display_phone_number,
        businessName: number.verified_name,
        businessAccountId: credentials.business_account_id ?? null,
      },
      webhookUrl: `${env.publicUrl}/webhooks/whatsapp`,
    };
  },

  async parse(body) {
    const result: ParsedWebhook[] = [];
    for (const entry of body?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {};
        const channelKey = value.metadata?.phone_number_id;
        if (!channelKey) continue;

        const names = new Map<string, string>((value.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
        const messages: IncomingMessage[] = (value.messages ?? []).map((m: any) => {
          const media = m[m.type] ?? {};
          return {
            sourceId: m.from,
            name: names.get(m.from),
            phone: `+${m.from}`,
            text: m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? media.caption ?? `[${m.type}]`,
            externalId: m.id,
            attachments: media.id ? [{ type: m.type, name: media.filename, url: `whatsapp-media:${media.id}` }] : [],
          };
        });
        const statuses: StatusUpdate[] = (value.statuses ?? []).map((s: any) => ({
          externalId: s.id,
          status: s.status,
          error: s.errors?.[0]?.title,
        }));
        result.push({ channelKey, messages, statuses });
      }
    }
    return result;
  },

  async send(inbox, message) {
    const post = async (content: object) => {
      const answer = await callApi<{ messages?: { id: string }[] }>(`${env.metaGraphUrl}/${inbox.channelKey}/messages`, {
        method: 'POST',
        headers: bearer(inbox.secrets.access_token),
        json: { messaging_product: 'whatsapp', to: message.to, ...content },
      });
      return answer.messages?.[0]?.id;
    };

    // After the 24-hour window: an approved template with its {{1}} {{2}} values
    if (message.template) {
      const { name, language, params } = message.template;
      const components = params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] : [];
      return { externalId: await post({ type: 'template', template: { name, language: { code: language }, components } }) };
    }

    // Files: one WhatsApp message each, by link. The text goes along as the first file's caption (not for audio).
    const files = message.attachments ?? [];
    let firstId: string | undefined;
    let textSent = false;
    for (const file of files) {
      const kind = fileKind(file.contentType);
      const withCaption: boolean = !textSent && kind !== 'audio' && !!message.text;
      const media = { link: file.url, ...(kind === 'document' ? { filename: file.name } : {}), ...(withCaption ? { caption: message.text } : {}) };
      firstId ??= await post({ type: kind, [kind]: media });
      textSent ||= withCaption;
    }
    if (message.text && !textSent) firstId ??= await post({ type: 'text', text: { body: message.text } });
    return { externalId: firstId };
  },
};
