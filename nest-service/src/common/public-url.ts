import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { env } from '../config/env';

/**
 * An address a store gives us to call (Settings → Integrations → Webhooks) must be https:// and on the
 * public internet. Otherwise anyone could make OmniDesk call its own network (a database, a cloud
 * metadata service…). While developing / testing, ALLOW_PRIVATE_WEBHOOK_URLS=true allows http:// and local addresses.
 */
export async function isAllowedOutgoingUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (env.allowPrivateWebhookUrls) return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  if (parsed.protocol !== 'https:') return false;

  const host = parsed.hostname.replace(/^\[|\]$/g, ''); // [::1] → ::1
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  return addresses.length > 0 && addresses.every(isPublicIp);
}

function isPublicIp(ip: string) {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip; // an IPv4 address written as IPv6
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    const isPrivate =
      a === 0 || a === 10 || a === 127 || a >= 224 || // "this network", private, this computer, multicast
      (a === 100 && b >= 64 && b <= 127) || // carrier network
      (a === 169 && b === 254) || // link-local (cloud metadata lives here)
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
    return !isPrivate;
  }
  const v6 = ip.toLowerCase();
  return !(v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80'));
}
