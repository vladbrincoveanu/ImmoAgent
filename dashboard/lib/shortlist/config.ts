import { localHost } from '@/lib/operator';

export const enabled = () => process.env.SHORTLISTS === 'test' && process.env.VERCEL_ENV !== 'production';

// Both launchers use the isolated database and Stripe sandbox. Only the
// original demo on 3109 may create an identity without going through Google.
export function localSandbox(host: string | null) {
  const mode = process.env.SHORTLIST_LOCAL;
  const allowed = (mode === '1' && host === '127.0.0.1:3109') ||
    (mode === 'google' && host === 'localhost:3110');
  return enabled() && allowed && !!host && localHost(host) &&
    process.env.MONGODB_URI === 'mongodb://127.0.0.1:27139/immo?replicaSet=shortlist';
}
export const localTest = (host: string | null) =>
  process.env.SHORTLIST_LOCAL === '1' && localSandbox(host);
export const isId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(s);
// Saved searches use the account + query digest for idempotent saves.
export const isSavedId = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const previewPath = (id: string) => '/shortlist?preview=' + id;
export const receiptPath = (id: string) => '/shortlist?order=' + id;
