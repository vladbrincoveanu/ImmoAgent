import { campaignSource } from './campaign';
import { entryChannel, entrySource, listingPath, publicPagePath } from './search-entry';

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

test('names the post or network behind a visit', () => {
  const source = (ref: string, query = '') => {
    const url = new URL('https://immo-wien.xyz/de' + query);
    return entrySource(url, ref, entryChannel(url, ref)!);
  };
  expect(source('https://www.reddit.com/', '?utm_source=reddit_1221_EN1')).toBe('reddit_1221_en1');
  for (const ref of ['https://l.instagram.com/', 'https://www.instagram.com/', 'android-app://com.instagram.android/']) {
    expect(source(ref)).toBe('instagram');
  }
  for (const ref of ['https://www.reddit.com/', 'https://out.reddit.com', 'android-app://com.reddit.frontpage/']) {
    expect(source(ref)).toBe('reddit');
  }
  for (const ref of ['https://www.linkedin.com/', 'https://lnkd.in/x', 'android-app://com.linkedin.android/']) {
    expect(source(ref)).toBe('linkedin');
  }
  for (const ref of ['https://t.co/abc', 'https://x.com', 'https://twitter.com']) expect(source(ref)).toBe('x');
  for (const ref of ['https://www.tiktok.com/', 'android-app://com.zhiliaoapp.musically/']) expect(source(ref)).toBe('tiktok');
  expect(source('https://nottiktok.com/')).toBe('referral');
  for (const ref of ['https://netflix.com', 'https://notreddit.com', 'https://reddit.com.example.org']) {
    expect(source(ref)).toBe('referral');
  }
  expect(source('https://www.google.at/')).toBe('google');
  expect(source('', '?utm_source=a.b')).toBe('campaign');
  expect(source('')).toBe('direct');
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
