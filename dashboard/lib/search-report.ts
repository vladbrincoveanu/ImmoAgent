import { landingPages, listingPath } from './search-entry';

export const periods = [
  { title: 'Today', from: 0, to: 0 },
  { title: 'Last 7 days', from: 0, to: 6 },
  { title: 'Last 30 days', from: 0, to: 29 },
  { title: 'Last 28 complete days', from: 1, to: 28 },
  { title: 'Previous 28 days', from: 29, to: 56 },
];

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
