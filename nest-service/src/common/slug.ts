import { randomBytes } from 'node:crypto';

/** "ABC Fashion" → "abc-fashion-3f9a" (a store's slug must be unique, so a short random end is added) */
export function slugFor(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'store';
  return `${base}-${randomBytes(2).toString('hex')}`;
}
