import { campaignSource } from './campaign';
import { entryChannel, listingPath, publicPagePath } from './search-entry';

test('only recognised search hosts count as organic, with campaigns kept separate', () => {
  const channel = (ref: string, query = '') => entryChannel(new URL('https://immo-wien.xyz/de' + query), ref);
  expect(channel('https://www.google.at/search?q=private')).toBe('google');
  expect(channel('https://www.google.com')).toBe('google');
  expect(channel('https://www.bing.com/')).toBe('bing');
  expect(channel('https://duckduckgo.com')).toBe('search');
  expect(channel('https://google.com.example.org')).toBe('referral');
  expect(channel('https://mail.google.com')).toBe('referral');
  expect(channel('https://accounts.google.com')).toBe('unknown');
  expect(channel('https://immo-wien.xyz/de', '?utm_source=sale')).toBe('unknown');
  expect(channel('')).toBe('unknown');
  for (const tag of ['gclid=ad', 'utm_medium=cpc', 'utm_source=google', 'utm_source=a.b']) {
    expect(channel('https://www.google.de/', '?' + tag)).toBe('campaign');
  }
  expect(channel('', '?utm_source=analytics_check_123')).toBeNull();
  expect(channel('', '?utm_source=chatgpt.com')).toBe('assistant');
  expect(channel('https://claude.ai')).toBe('assistant');
  expect(campaignSource('ChatGPT.com')).toBe('chatgpt');
  expect(campaignSource('chatgpt.com.example')).toBe('');
});

test('accepts public entry pages in both languages and suppresses private IDs', () => {
  for (const path of ['/de/genossenschaftswohnungen/1220-wien', '/coop/vienna/1220']) {
    expect(publicPagePath(path)).toBe(path);
  }
  expect(publicPagePath('/dashboard/listings/0123456789abcdef01234567')).toBe(listingPath);
  for (const path of ['/admin', '/account', '/dashboard?rent=900', '/coop/vienna/1240']) {
    expect(publicPagePath(path)).toBeNull();
  }
});
