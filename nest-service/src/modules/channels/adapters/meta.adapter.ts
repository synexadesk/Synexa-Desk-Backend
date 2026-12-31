import { env } from '../../../config/env';
import { ChannelAdapter, IncomingMessage, ParsedWebhook } from '../channel.types';
import { callApi, need } from './call-api';
import { fileKind } from './files';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * Facebook Messenger and Instagram DMs (both through Meta's Messenger Platform).
 * The user logs in with Facebook in the app and picks a page; the frontend then sends us:
 *   messenger: page_id + page_access_token
 *   instagram: instagram_account_id + page_access_token (of the page linked to the account)
 * Webhook: /webhooks/meta, set once in the Meta dashboard.
 */
function metaAdapter(kind: 'messenger' | 'instagram'): ChannelAdapter {
  const idField = kind === 'messenger' ? 'page_id' : 'instagram_account_id';

  return {
    replyWindowHours: 24,

    async connect(credentials) {
      need(credentials, [idField, 'page_access_token']);
      const id = credentials[idField];
      const token = credentials.page_access_token;
      const fields = kind === 'messenger' ? 'name' : 'username';
      const account = await callApi<{ name?: string; username?: string }>(`${env.metaGraphUrl}/${id}?fields=${fields}`, { headers: bearer(token) });

      // Messenger: ask Meta to send this page's messages and post comments ("feed") to our app.
      // (Instagram comments come with the app's "comments" webhook field, set once in the Meta dashboard.)
      if (kind === 'messenger') {
        await callApi(`${env.metaGraphUrl}/${id}/subscribed_apps`, {
          method: 'POST',
          headers: bearer(token),
          form: { subscribed_fields: 'messages,message_reads,feed' },
        });
      }
      return {
        channelKey: id,
        secrets: { page_access_token: token },
        config: kind === 'messenger' ? { page: account.name } : { account: `@${account.username}` },
        webhookUrl: `${env.publicUrl}/webhooks/meta`,
      };
    },

    async lookupProfile(inbox, sourceId) {
      const headers = bearer(inbox.secrets.page_access_token);
      let name: string | undefined;
      let avatarUrl: string | undefined;

      // 1) The person's own profile. Needs Meta's "Business Asset User Profile Access" feature on the app.
      try {
        const fields = kind === 'messenger' ? 'name,profile_pic' : 'name,username,profile_pic';
        const profile = await callApi<{ name?: string; username?: string; profile_pic?: string }>(`${env.metaGraphUrl}/${sourceId}?fields=${fields}`, { headers });
        name = profile.name || (profile.username ? `@${profile.username}` : undefined);
        avatarUrl = profile.profile_pic;
      } catch {
        // not allowed (yet): try the page's conversation below
      }

      // 2) Messenger: the name is in the conversation's participants, even without the feature above
      if (!name && kind === 'messenger') {
        try {
          const list = await callApi<{ data?: { participants?: { data?: { id: string; name?: string }[] } }[] }>(
            `${env.metaGraphUrl}/${inbox.channelKey}/conversations?platform=messenger&user_id=${encodeURIComponent(sourceId)}&fields=participants&limit=1`,
            { headers },
          );
          name = list.data?.[0]?.participants?.data?.find((person) => person.id === sourceId)?.name;
        } catch {
          // keep the placeholder name
        }
      }
      return name || avatarUrl ? { name, avatarUrl } : null;
    },

    async parse(body) {
      const result: ParsedWebhook[] = [];
      for (const entry of body?.entry ?? []) {
        const messages: IncomingMessage[] = [];
        for (const event of entry.messaging ?? []) {
          const m = event.message;
          if (!m || m.is_echo) continue; // is_echo = a message WE sent, Meta repeats it back
          messages.push({
            sourceId: event.sender.id,
            name: `${kind === 'messenger' ? 'Messenger' : 'Instagram'} user ${String(event.sender.id).slice(-4)}`,
            text: m.text ?? (m.attachments?.length ? `[${m.attachments[0].type}]` : ''),
            externalId: m.mid,
            attachments: (m.attachments ?? []).map((a: any) => ({ type: a.type, url: a.payload?.url })),
          });
        }
        result.push({ channelKey: String(entry.id), messages, statuses: [] });
      }
      return result;
    },

    async send(inbox, message) {
      const post = async (content: object) => {
        const answer = await callApi<{ message_id?: string }>(`${env.metaGraphUrl}/me/messages`, {
          method: 'POST',
          headers: bearer(inbox.secrets.page_access_token),
          json: { recipient: { id: message.to }, messaging_type: 'RESPONSE', message: content },
        });
        return answer.message_id;
      };
      // Files first (Meta downloads each from its link), then the text
      let firstId: string | undefined;
      for (const file of message.attachments ?? []) {
        const kind = fileKind(file.contentType);
        firstId ??= await post({ attachment: { type: kind === 'document' ? 'file' : kind, payload: { url: file.url, is_reusable: false } } });
      }
      if (message.text) firstId ??= await post({ text: message.text });
      return { externalId: firstId };
    },
  };
}

export const messengerAdapter = metaAdapter('messenger');
export const instagramAdapter = metaAdapter('instagram');
