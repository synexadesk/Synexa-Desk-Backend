import { createHmac, randomBytes } from 'node:crypto';

// Two-factor codes (TOTP, RFC 6238), the 6-digit code that changes every 30 seconds
// in Google Authenticator, Microsoft Authenticator, 1Password…

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // base32, what authenticator apps expect

/** A new secret, e.g. "JBSWY3DPEHPK3PXP…" (the user types or scans it into their app) */
export function newTotpSecret() {
  const bytes = randomBytes(20);
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let secret = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) secret += ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
  return secret;
}

function base32ToBytes(secret: string) {
  let bits = '';
  for (const char of secret.replace(/=+$/, '').toUpperCase()) bits += ALPHABET.indexOf(char).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** The 6-digit code for a moment in time (`step` -1 / +1 = the code before / after) */
export function totpCode(secret: string, time = Date.now(), step = 0) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30_000) + step));
  const hash = createHmac('sha1', base32ToBytes(secret)).update(counter).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  const number = ((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3];
  return String(number % 1_000_000).padStart(6, '0');
}

/** Is this code right? (the code before and after are accepted too, for clocks that are a bit off) */
export function checkTotp(secret: string, code: string) {
  const typed = code.replace(/\s/g, '');
  return [-1, 0, 1].some((step) => totpCode(secret, Date.now(), step) === typed);
}

/** The link an authenticator app understands (also what a QR code holds) */
export function totpUrl(secret: string, email: string) {
  return `otpauth://totp/Synexa%20Desk:${encodeURIComponent(email)}?secret=${secret}&issuer=Synexa%20Desk`;
}
