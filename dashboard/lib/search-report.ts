import { landingPages, listingPath } from './search-entry';

export const periods = [
  { title: 'Today', from: 0, to: 0 },
  { title: 'Last 7 days', from: 0, to: 6 },
  { title: 'Last 30 days', from: 0, to: 29 },
  { title: 'Last 28 complete days', from: 1, to: 28 },
  { title: 'Previous 28 days', from: 29, to: 56 },
  { title: 'Last 7 complete days', from: 1, to: 7 },
  { title: 'Previous 7 complete days', from: 8, to: 14 },
];

// Describe the page that brought someone in. A visitor can be interested in both markets.
export function landingAudience(path: string) {
  if (path === '/coop/private' || path === '/dashboard/listings/[transfer]') return 'Transfers';
  if (path === '/coop' || path.startsWith('/coop/vienna') || path.startsWith('/de/genossenschaftswohnungen') ||
    path === '/dashboard/listings/[rental]') return 'Co-ops';
  if (['/price-cuts', '/de/preissenkungen', '/buyer-check', '/dashboard', '/dashboard/map', '/dashboard/listings/[sale]',
    '/around-vienna', '/vienna-houses'].includes(path)) return 'Buyers';
  return 'General';
}

export const language = (path: string) => path === '/de' || path.startsWith('/de/') ? 'DE' : 'EN';
export const consoleSources = ['organic', 'all', 'google'];
export type Selection = { period: string; lang: string; page: string; source: string };
export const initialSelection: Selection = { period: '1', lang: 'all', page: '', source: 'organic' };

// Only public destinations and the combined listing group can reach Google.
export function readSelection(input: Pick<URLSearchParams, 'get'>) {
  const period = input.get('period') ?? initialSelection.period;
  const lang = input.get('lang') ?? initialSelection.lang;
  const page = input.get('page') ?? '';
  const source = input.get('source') ?? initialSelection.source;
  if (!consoleSources.includes(source)) return null;
  if (!periods.some((_, index) => String(index) === period) || !['all', 'DE', 'EN'].includes(lang)) return null;
  if (page && !landingPages.has(page) && page !== listingPath) return null;
  if (page && lang !== 'all' && language(page) !== lang) return null;
  return { period, lang, page, source };
}
