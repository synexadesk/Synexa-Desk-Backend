import { BadRequestException } from '@nestjs/common';
import { env } from '../../../config/env';
import { hmac, randomToken } from '../../../common/security';
import { ChannelAdapter } from '../channel.types';
import { callApi, need } from './call-api';

/** The signature on every reply we send: X-SynexaDesk-Signature: sha256=<HMAC-SHA256(api key, body)> */
export const apiSignature = (apiKey: string, body: string) => `sha256=${hmac('sha256', apiKey, body, 'hex')}`;

/**
 * API channel: your own app (a mobile app, another chat tool…) talks to OmniDesk.
 *   In:  POST /webhooks/api/<inbox key>  header x-api-key: <api key>
 *        { source_id, name?, email?, phone?, text, external_id? }   (source_id = who wrote, in your app)
 *   Out: every agent reply is POSTed to your webhook_url, signed with the same api key:
 *        { event: "message.created", inbox_key, to: <source_id>, text }
 * The user gives: webhook_url. The api key is made here and shown once.
 */
export const apiAdapter: ChannelAdapter = {
  async connect(credentials) {
    need(credentials, ['webhook_url']);
    if (!/^https?:\/\/\S+$/.test(credentials.webhook_url)) throw new BadRequestException('webhook_url must start with https:// (or http:// while testing)');
    const inboxKey = `api_${randomToken().slice(0, 24)}`;
    const apiKey = randomToken();
    return {
      channelKey: inboxKey,
      secrets: { api_key: apiKey },
      config: { webhookUrl: credentials.webhook_url },
      webhookUrl: `${env.publicUrl}/webhooks/api/${inboxKey}`,
      shownOnce: { api_key: apiKey },
    };
  },

  // The inbox key comes from the URL (see the webhooks controller)
  async parse(body: any & { inboxKey: string }) {
    if (!body?.source_id || !body?.text) throw new BadRequestException('Send source_id and text');
    return [
      {
        channelKey: body.inboxKey,
        messages: [
          {
            sourceId: String(body.source_id),
            name: body.name,
            email: body.email,
            phone: body.phone,
            text: String(body.text),
            externalId: body.external_id ? String(body.external_id) : undefined,
          },
        ],
        statuses: [],
      },
    ];
  },

  async send(inbox, message) {
    const attachments = (message.attachments ?? []).map((f) => ({ name: f.name, content_type: f.contentType, url: f.url }));
    const body = JSON.stringify({ event: 'message.created', inbox_key: inbox.channelKey, to: message.to, text: message.text, ...(attachments.length ? { attachments } : {}) });
    const answer = await callApi<{ id?: string }>(String(inbox.config.webhookUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-synexadesk-signature': apiSignature(inbox.secrets.api_key, body) },
      json: JSON.parse(body),
    });
    return { externalId: answer?.id };
  },
};
