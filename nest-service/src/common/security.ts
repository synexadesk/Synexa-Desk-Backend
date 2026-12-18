import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env';

// Passwords are stored as  scrypt$<salt>$<hash>  — never as plain text.
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function checkPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [method, salt, hash] = stored.split('$');
  if (method !== 'scrypt' || !salt || !hash) return false;
  const tried = scryptSync(password, salt, 64);
  return timingSafeEqual(tried, Buffer.from(hash, 'hex'));
}

// A long random string, used as a refresh token
export function randomToken(): string {
  return randomBytes(48).toString('base64url');
}

// Tokens are saved as a SHA-256 hash, so a database leak can't be used to log in
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// ---------- Secrets (channel keys, email passwords) ----------
// Saved as  iv (12 bytes) + tag (16 bytes) + encrypted data, using AES-256-GCM and SECRETS_KEY.

/** Encrypts an object, e.g. { access_token: "…" }, for a *_encrypted column */
export function encryptSecrets(value: object): Uint8Array<ArrayBuffer> {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(env.secretsKey, 'base64'), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), data]));
}

/** Reads back what encryptSecrets() saved. Empty column → {} */
export function decryptSecrets<T = Record<string, string>>(saved: Uint8Array | null): T {
  if (!saved || saved.length === 0) return {} as T;
  const bytes = Buffer.from(saved);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(env.secretsKey, 'base64'), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const text = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  return JSON.parse(text) as T;
}

// ---------- Webhook signatures ----------

/** HMAC of a webhook body, e.g. hmac('sha256', appSecret, rawBody, 'hex') */
export function hmac(algorithm: 'sha1' | 'sha256', secret: string, data: string | Buffer, encoding: 'hex' | 'base64'): string {
  return createHmac(algorithm, secret).update(data).digest(encoding);
}

/** Compares two signatures without leaking timing information */
export function sameSignature(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
