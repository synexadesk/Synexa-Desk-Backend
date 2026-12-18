import { Global, Injectable, Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { env } from '../config/env';
import { hmac, sameSignature } from './security';

const LINK_DAYS = 7;

/**
 * A link to a file that works without logging in, for 7 days: PUBLIC_URL/files/<token>
 * (WhatsApp, Telegram, email… download the file from it; the browser shows it).
 * token = the file's key (base64url) . expiry time . signature
 */
export function fileLink(storageKey: string, days = LINK_DAYS) {
  const key = Buffer.from(storageKey).toString('base64url');
  const expires = Math.floor(Date.now() / 1000) + days * 86_400;
  return `${env.publicUrl}/files/${key}.${expires}.${sign(key, expires)}`;
}

/** The file's key from a link's token, or null when the token is wrong or too old */
export function keyFromToken(token: string) {
  const [key, expires, signature] = token.split('.');
  if (!key || !expires || !sameSignature(signature, sign(key, Number(expires)))) return null;
  if (Number(expires) < Date.now() / 1000) return null;
  return Buffer.from(key, 'base64url').toString();
}

function sign(key: string, expires: number) {
  return hmac('sha256', env.jwtSecret, `file:${key}.${expires}`, 'hex').slice(0, 32);
}

/**
 * Attachments. Each store has its own folder:  <store id>/<year-month>/<random id>-<file name>
 *   - SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY set → a private Supabase Storage bucket
 *   - otherwise → this server's disk (UPLOAD_DIR)
 * The database only keeps the file's key (message_attachments.storage_key); a link is made from it when someone needs it.
 */
@Injectable()
export class FileStorage {
  /** Saves the bytes → the file's key (keep it in message_attachments.storage_key) */
  async save(tenantId: string, fileName: string, bytes: Buffer) {
    const safeName = fileName.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'file';
    const month = new Date().toISOString().slice(0, 7);
    const key = `${tenantId}/${month}/${randomUUID()}-${safeName}`;

    if (supabaseOn()) {
      await saveToSupabase(key, bytes);
    } else {
      const path = pathOnDisk(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
    return key;
  }

  read(key: string) {
    return readStoredFile(key);
  }

  /** Deletes the file (a file that is already gone is fine) */
  async remove(key: string) {
    if (!supabaseOn()) return rm(pathOnDisk(key), { force: true });
    const response = await fetch(objectUrl(key), { method: 'DELETE', headers: supabaseHeaders(), signal: AbortSignal.timeout(30_000) });
    if (!response.ok && response.status !== 404 && response.status !== 400) throw new Error(`Supabase Storage: the file was not deleted (${response.status})`);
  }
}

/** The bytes of a saved file (also for code outside Nest's services, like a channel adapter) */
export function readStoredFile(key: string) {
  return supabaseOn() ? readFromSupabase(key) : readFile(pathOnDisk(key));
}

// The file's place on disk (a key can never point outside UPLOAD_DIR)
function pathOnDisk(key: string) {
  const root = resolve(env.uploadDir);
  const path = resolve(join(root, key));
  if (!path.startsWith(root + '/')) throw new Error('Bad file key');
  return path;
}

// ---------- Supabase Storage (REST API, private bucket) ----------

const supabaseOn = () => Boolean(env.supabaseUrl && env.supabaseServiceKey);
// The new "secret key" (sb_secret_…) goes in the apikey header only; the old service_role key (a JWT) also goes in Authorization
const supabaseHeaders = (): Record<string, string> =>
  env.supabaseServiceKey.startsWith('sb_') ? { apikey: env.supabaseServiceKey } : { authorization: `Bearer ${env.supabaseServiceKey}`, apikey: env.supabaseServiceKey };
const objectUrl = (key: string) => `${env.supabaseUrl}/storage/v1/object/${env.supabaseBucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
const MAX_FILE_BYTES = 50 * 1024 * 1024; // the free Supabase plan allows 50 MB per file

let bucketReady: Promise<void> | null = null;

/** Makes the private bucket once per run (it is fine when it already exists) */
function ensureBucket() {
  bucketReady ??= createBucket().catch((e) => {
    bucketReady = null; // try again next time
    throw e;
  });
  return bucketReady;
}

async function createBucket() {
  const response = await fetch(`${env.supabaseUrl}/storage/v1/bucket`, {
    method: 'POST',
    headers: { ...supabaseHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ id: env.supabaseBucket, name: env.supabaseBucket, public: false, file_size_limit: MAX_FILE_BYTES }),
    signal: AbortSignal.timeout(20_000),
  });
  if (response.ok) return;
  const text = await response.text();
  if (response.status === 409 || /already exists/i.test(text)) return;
  throw new Error(`Supabase Storage: the bucket could not be made (${response.status})`);
}

async function saveToSupabase(key: string, bytes: Buffer) {
  await ensureBucket();
  const response = await fetch(objectUrl(key), {
    method: 'POST',
    headers: { ...supabaseHeaders(), 'content-type': 'application/octet-stream', 'x-upsert': 'false' },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Supabase Storage: the file was not saved (${response.status})`);
}

async function readFromSupabase(key: string) {
  const response = await fetch(objectUrl(key), { headers: supabaseHeaders(), signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Supabase Storage: the file was not found (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

@Global()
@Module({ providers: [FileStorage], exports: [FileStorage] })
export class FileStorageModule {}
