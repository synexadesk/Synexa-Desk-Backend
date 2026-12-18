import { env } from '../../config/env';

const MAX_BYTES = 50 * 1024 * 1024; // a customer's file bigger than this is not kept (the message still is)

/** A file a customer sent: what the channel gave us (bytes, a link, or a WhatsApp media id) */
export interface IncomingFile {
  type: string; // "image", "application/pdf"…
  name?: string;
  url?: string; // https link, or "whatsapp-media:<id>"
  content?: Buffer; // email: the bytes are already there
}

/**
 * Gets the bytes of a customer's file, so OmniDesk keeps its own copy (provider links stop working after a while).
 *   email      → the bytes came with the email
 *   WhatsApp   → ask Meta for the media's download link, then download it with the inbox's token
 *   Messenger / Instagram → a public link from Meta
 *   SMS (Twilio) → a link that needs the account's login
 * Returns null when there is nothing to download.
 */
export async function downloadIncomingFile(file: IncomingFile, channelType: string, secrets: Record<string, string>) {
  if (file.content) return file.content;
  if (!file.url) return null;

  if (file.url.startsWith('whatsapp-media:')) {
    const auth = { authorization: `Bearer ${secrets.access_token}` };
    const media = await getJson<{ url: string }>(`${env.metaGraphUrl}/${file.url.slice('whatsapp-media:'.length)}`, auth);
    return getBytes(media.url, auth);
  }
  if (channelType === 'sms') {
    const login = Buffer.from(`${secrets.account_sid}:${secrets.auth_token}`).toString('base64');
    return getBytes(file.url, { authorization: `Basic ${login}` });
  }
  return getBytes(file.url, {});
}

async function getJson<T>(url: string, headers: Record<string, string>) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as T;
}

async function getBytes(url: string, headers: Record<string, string>) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`The file could not be downloaded (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error('The file is too big to keep');
  return bytes;
}
