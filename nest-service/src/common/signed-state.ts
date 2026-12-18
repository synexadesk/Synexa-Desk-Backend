import { env } from '../config/env';
import { hmac, sameSignature } from './security';

/**
 * The "state" of a sign-in with Google / Microsoft / TikTok: we send it along, the provider sends it back.
 * It says which store + inbox the sign-in is for, is signed (nobody can change it) and works for 15 minutes.
 * `purpose` keeps one kind of state from being used for another.
 */
export function makeSignedState(purpose: string, data: Record<string, string>) {
  const body = Buffer.from(JSON.stringify({ ...data, expires: Math.floor(Date.now() / 1000) + 15 * 60 })).toString('base64url');
  return `${body}.${sign(purpose, body)}`;
}

/** The data inside a state, or null when it was changed or is too old */
export function readSignedState(purpose: string, state: string): Record<string, string> | null {
  const [body, signature] = state.split('.');
  if (!body || !sameSignature(signature, sign(purpose, body))) return null;
  const { expires, ...data } = JSON.parse(Buffer.from(body, 'base64url').toString());
  return expires > Date.now() / 1000 ? data : null;
}

const sign = (purpose: string, body: string) => hmac('sha256', env.jwtSecret, `${purpose}:${body}`, 'hex').slice(0, 32);
