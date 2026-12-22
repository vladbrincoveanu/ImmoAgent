import { expect, test } from '@playwright/test';
import { publicPaths, showLocation, site } from '../lib/site';

test('the robots sitemap index leads to complete, disjoint feeds without redirects', async ({ request, page }) => {
  const robots = await request.get('/robots.txt', { maxRedirects: 0 });
  expect(robots.status()).toBe(200);
  expect((await robots.text()).split('\n')).toContain('Sitemap: ' + site + '/sitemap.xml');

  async function read(path: string, root: 'sitemapindex' | 'urlset') {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toMatch(/^application\/xml\b/);
    const feed = await page.evaluate(({ xml, root }) => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9';
      const tag = root === 'urlset' ? 'url' : 'sitemap';
      const entries = Array.from(doc.documentElement.children);
      return {
        root: doc.documentElement.localName,
        namespace: doc.documentElement.namespaceURI,
        urls: entries.map(entry => entry.localName === tag && entry.namespaceURI === ns
          ? entry.getElementsByTagNameNS(ns, 'loc')[0]?.textContent ?? '' : ''),
      };
    }, { xml: await response.text(), root });
    expect(feed.root).toBe(root);
    expect(feed.namespace).toBe('http://www.sitemaps.org/schemas/sitemap/0.9');
    expect(feed.urls.length).toBeGreaterThan(0);
    expect(feed.urls.length).toBeLessThanOrEqual(50_000);
    expect(feed.urls.every(url => url.startsWith(site + '/'))).toBe(true);
    return feed.urls;
  }

  const index = await read('/sitemap.xml', 'sitemapindex');
  expect(index.sort()).toEqual(['/sitemap-pages.xml', '/sitemap-purchases.xml', '/sitemap-rentals.xml'].map(p => site + p));
  const urls = (await Promise.all(index.map(url => read(url.slice(site.length), 'urlset')))).flat();
  expect(new Set(urls).size).toBe(urls.length);
  for (const path of publicPaths) expect(urls).toContain(site + path);
  expect(urls.join('\n')).not.toMatch(/\/(admin|api|account|shortlist)\b|[?#]/);
  if (!showLocation) {
    expect(urls).not.toContain(site + '/dashboard/location');
    const hidden = await request.get('/dashboard/location', { maxRedirects: 0 });
    expect(hidden.status()).toBe(307);
    expect(hidden.headers().location).toBe('/dashboard/map');
  }
});
