import { campaignSource } from './campaign';
import { districtPages } from './coop-directory';
import { publicPaths } from './site';

export const channels = ['google', 'bing', 'search', 'assistant', 'campaign', 'referral', 'unknown'] as const;
export type Channel = typeof channels[number];

export const landingPages: ReadonlySet<string> = new Set([...publicPaths, ...districtPages.flatMap(d => Object.values(d.paths)),
  '/dashboard/taken', '/dashboard/districts-3d', '/dashboard/location', '/legal']);
export const listingPath = '/dashboard/listings/[id]';
export const listingLabels = new Map([
  [listingPath, 'Listing details'],
  ['/dashboard/listings/[sale]', 'Purchase listing'],
  ['/dashboard/listings/[rental]', 'Provider rental'],
  ['/dashboard/listings/[transfer]', 'Private transfer'],
]);

export function publicPagePath(path: string) {
  if (/^\/dashboard\/listings\/[a-f0-9]{24}$/i.test(path)) return listingPath;
  return landingPages.has(path) ? path : null;
}

export const operatorSource = /^(analytics_check|internal|ops_check|launch_check)([_-]|$)/i;

// Classify in the browser so that neither URLs nor search terms leave the page.
export function entryChannel(url: URL, referrer: string): Channel | null {
  const params = url.searchParams;
  const source = params.get('utm_source')?.toLowerCase();
  if (source && operatorSource.test(source)) return null;
  let host = '';
  if (referrer) {
    try {
      const ref = new URL(referrer);
      if (ref.origin === url.origin) return 'unknown';
      host = ref.hostname.replace(/^www\./, '');
    } catch { /* Treat an unreadable referrer as missing. */ }
  }
  if (['gclid', 'dclid', 'msclkid', 'gbraid', 'wbraid', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']
    .some(key => params.has(key))) return 'campaign';
  if (source === 'chatgpt.com') return 'assistant';
  if (params.has('utm_source')) return 'campaign';
  if (!host || host === 'accounts.google.com' || host === 'checkout.stripe.com') return 'unknown';
  if (/^google\.(com|at|de|ch|co\.uk|fr|it|es|nl|pl|cz|sk|hu|ro|co\.in|ca|com\.au)$/.test(host)) return 'google';
  if (host === 'bing.com') return 'bing';
  if (['duckduckgo.com', 'search.yahoo.com', 'search.brave.com', 'ecosia.org', 'startpage.com'].includes(host)) return 'search';
  if (['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com', 'meta.ai'].includes(host)) return 'assistant';
  return 'referral';
}

// Apps report a package name instead of a website.
const networks: [string, RegExp][] = [
  ['reddit', /(^|\.)(reddit\.com|redd\.it)$|^com\.reddit\.frontpage$/],
  ['instagram', /(^|\.)(instagram\.com|instagr\.am)$|^com\.instagram\.android$/],
  ['tiktok', /(^|\.)tiktok\.com$|^com\.zhiliaoapp\.musically$/],
  ['linkedin', /(^|\.)(linkedin\.com|lnkd\.in)$|^com\.linkedin\.android$/],
  ['x', /(^|\.)(x\.com|twitter\.com)$|^t\.co$|^com\.twitter\.android$/],
];

// Name the post behind a visit: its own tag first, then the network it was posted on.
export function entrySource(url: URL, referrer: string, channel: Channel) {
  const tag = campaignSource(url.searchParams.get('utm_source'));
  if (tag) return tag;
  if (channel === 'unknown') return 'direct';
  if (channel !== 'referral') return channel;
  const host = new URL(referrer).hostname;
  return networks.find(([, hosts]) => hosts.test(host))?.[0] ?? channel;
}
