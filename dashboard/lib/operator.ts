import { site } from './site';

export function operator() {
  const name = process.env.SITE_OPERATOR_NAME?.trim();
  const address = process.env.SITE_OPERATOR_ADDRESS?.trim();
  return name && address ? { name, address, details: process.env.SITE_OPERATOR_DETAILS?.trim() } : null;
}

export function localHost(host: string) {
  return !process.env.VERCEL && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
}

export function loginAvailable(host: string | null) {
  if (!host || (host !== new URL(site).host && !localHost(host))) return false;
  return Boolean(operator() && process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}
