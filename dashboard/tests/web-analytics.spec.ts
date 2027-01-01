import { expect, test, type Page } from '@playwright/test';
import type { BeforeSend } from '@vercel/analytics/next';
import { site } from '../lib/site';

test('local visits leave analytics off', async ({ page }) => {
  const ready = page.waitForResponse(r => r.url().endsWith('/api/account'));
  await page.goto('/legal');
  await ready;
  await expect(page.getByRole('link', { name: 'Vercel Web Analytics' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Optional analytics' })).toHaveCount(0);
  expect((await page.context().cookies()).some(c => c.name === 'immo_analytics')).toBe(false);
  await expect(page.locator('script[data-sdkn]')).toHaveCount(0);
});

async function localSite(page: Page, baseURL: string, optional = false) {
  // Serve the production origin entirely from local fixtures. Never send test visits.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== site) return route.abort();
    if (!['document', 'script', 'stylesheet'].includes(route.request().resourceType())) {
      return route.fulfill({ status: 204 });
    }
    if (url.pathname === '/_vercel/insights/script.js') {
      return route.fulfill({ contentType: 'application/javascript', body: '' });
    }
    const response = await route.fetch({ url: baseURL + url.pathname + url.search, maxRedirects: 0 });
    if (optional && route.request().resourceType() === 'document') {
      // Enable the prompt in the local server-component fixture only.
      const body = (await response.text()).replace('\\"optional\\":false', '\\"optional\\":true');
      return route.fulfill({ response, body });
    }
    await route.fulfill({ response });
  });
}

test('the mobile analytics choice is visible before content, optional and remembered', async ({ page, baseURL }) => {
  await localSite(page, baseURL!, true);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(site + '/de');
  const prompt = page.getByRole('complementary', { name: 'Optionale Analyse' });
  await expect(prompt.getByRole('button', { name: 'Erlauben' })).toBeInViewport();
  const decline = prompt.getByRole('button', { name: 'Ablehnen' });
  await expect(decline).toBeInViewport();
  const choice = async () => (await page.context().cookies()).find(c => c.name === 'immo_analytics')?.value;
  expect(await choice()).toBeUndefined();
  await decline.click();
  await expect(prompt).toHaveCount(0);
  expect(await choice()).toBe('decline');
  await page.reload();
  await expect(page.locator('script[data-sdkn]')).toHaveCount(1);
  await expect(prompt).toHaveCount(0);
  await page.context().clearCookies();
  await page.addInitScript(() => Object.defineProperty(navigator, 'doNotTrack', { value: '1' }));
  await page.reload();
  await expect(page.locator('script[data-sdkn]')).toHaveCount(1);
  await expect(prompt).toHaveCount(0);
  expect(await choice()).toBeUndefined();
});

test('public page views keep only the campaign source and group listing IDs', async ({ page, baseURL }) => {
  await localSite(page, baseURL!);
  await page.goto(site + '/de?utm_source=Wien&dest_name=private#compare');
  await expect(page.locator('script[data-sdkn="@vercel/analytics/next"]')).toHaveCount(1);
  await expect(page.locator('meta[name=referrer]')).toHaveAttribute('content', 'strict-origin');
  const views = await page.evaluate(() => {
    const filter = window.vaq?.find(([name]) => name === 'beforeSend')?.[1] as BeforeSend;
    return [location.href, '/dashboard?max_equity=50000&dest_lat=48.2', '/dashboard/listings/0123456789abcdef01234567',
      '/de/genossenschaftswohnungen/1220-wien?rent=900', '/de/genossenschaftswohnungen/ohne-eigenmittel',
      '/coop/vienna?budget=900', '/coop/vienna/1220?rent=900', '/coop/vienna/no-upfront-contribution',
      '/coop/vienna/other', '/de/genossenschaftswohnungen/private', '/account', '/mcp/account', '/admin/demand', '/unknown'].map(path =>
      filter({ type: 'pageview', url: new URL(path, location.origin).href })?.url ?? null);
  });
  expect(views).toEqual([site + '/de?utm_source=wien', site + '/dashboard',
    site + '/dashboard/listings/[id]', site + '/de/genossenschaftswohnungen/1220-wien',
    site + '/de/genossenschaftswohnungen/ohne-eigenmittel', site + '/coop/vienna', site + '/coop/vienna/1220',
    site + '/coop/vienna/no-upfront-contribution', null, null, null, null, null, null]);
  expect(await page.evaluate(() => {
    localStorage.setItem('immo-own-device', '1');
    const filter = window.vaq?.find(([name]) => name === 'beforeSend')?.[1] as BeforeSend;
    return filter({ type: 'pageview', url: location.href });
  })).toBeNull();
});

test('an owner browser stays out of both visit counts, even signed out', async ({ page }) => {
  let admin = true;
  let visits = 0;
  await page.route('**/api/account', route => route.fulfill({ json: {
    available: true, marker: 'guest', initial: null, history: false, marks: false, profilePro: false, admin,
  } }));
  await page.route('**/api/search-visit', route => { visits++; return route.fulfill({ status: 204 }); });
  await page.goto('/legal');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('immo-own-device'))).toBe('1');

  admin = false;
  visits = 0;
  const account = page.waitForResponse(r => r.url().endsWith('/api/account'));
  await page.goto('/de?utm_source=wien');
  await account;
  await page.waitForLoadState('networkidle');
  expect(visits).toBe(0);

  // The same page counts again once the marker is gone.
  await page.evaluate(() => localStorage.removeItem('immo-own-device'));
  await page.reload();
  await expect.poll(() => visits).toBe(1);
});
