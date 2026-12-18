import { env } from '../../../config/env';
import { hmac, sameSignature } from '../../../common/security';
import { ChannelAdapter, StatusUpdate } from '../channel.types';
import { callApi, need } from './call-api';
import { textWithLinks } from './files';

const basicAuth = (sid: string, token: string) => ({ authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` });
const cleanNumber = (n: string) => n.replace(/[^\d+]/g, '');

/**
 * Twilio's signature: HMAC-SHA1 of (the full URL + every form field name and value, sorted by name),
 * using the account's auth token. https://www.twilio.com/docs/usage/security
 */
export function twilioSignatureOk(authToken: string, url: string, form: Record<string, string>, header: string | undefined) {
  const data = url + Object.keys(form).sort().map((key) => key + form[key]).join('');
  return sameSignature(header, hmac('sha1', authToken, data, 'base64'));
}

/**
 * SMS through Twilio. The user gives: account_sid, auth_token, phone_number.
 * Webhook: paste /webhooks/twilio into Twilio → Phone number → "A message comes in".
 */
export const twilioAdapter: ChannelAdapter = {
  async connect(credentials) {
    need(credentials, ['account_sid', 'auth_token', 'phone_number']);
    await callApi(`${env.twilioApiUrl}/2010-04-01/Accounts/${credentials.account_sid}.json`, {
      headers: basicAuth(credentials.account_sid, credentials.auth_token),
    });
    const number = cleanNumber(credentials.phone_number);
    return {
      channelKey: number,
      secrets: { account_sid: credentials.account_sid, auth_token: credentials.auth_token },
      config: { phoneNumber: number },
      webhookUrl: `${env.publicUrl}/webhooks/twilio`,
    };
  },

  // Twilio sends two kinds of form posts: a new SMS, or a status update of an SMS we sent
  async parse(form: Record<string, string>) {
    const isStatus = form.MessageStatus && form.MessageStatus !== 'received' && form.Body === undefined;
    if (isStatus) {
      const map: Record<string, StatusUpdate['status'] | undefined> = { sent: 'sent', delivered: 'delivered', undelivered: 'failed', failed: 'failed' };
      const status = map[form.MessageStatus];
      // In a status update, From is OUR number
      return [{ channelKey: cleanNumber(form.From), messages: [], statuses: status ? [{ externalId: form.MessageSid, status, error: form.ErrorCode }] : [] }];
    }
    const media = Number(form.NumMedia ?? 0);
    return [
      {
        channelKey: cleanNumber(form.To),
        statuses: [],
        messages: [
          {
            sourceId: cleanNumber(form.From),
            phone: cleanNumber(form.From),
            text: form.Body ?? '',
            externalId: form.MessageSid,
            attachments: Array.from({ length: media }, (_, i) => ({ type: form[`MediaContentType${i}`] ?? 'file', url: form[`MediaUrl${i}`] })),
          },
        ],
      },
    ];
  },

  async send(inbox, message) {
    const { account_sid, auth_token } = inbox.secrets;
    const answer = await callApi<{ sid: string }>(`${env.twilioApiUrl}/2010-04-01/Accounts/${account_sid}/Messages.json`, {
      method: 'POST',
      headers: basicAuth(account_sid, auth_token),
      form: {
        To: message.to,
        From: inbox.channelKey,
        // MMS carries one file; any other file goes as a link in the text
        Body: textWithLinks(message.text, (message.attachments ?? []).slice(1)),
        ...(message.attachments?.length ? { MediaUrl: message.attachments[0].url } : {}),
        StatusCallback: `${env.publicUrl}/webhooks/twilio`,
      },
    });
    return { externalId: answer.sid };
  },
};
