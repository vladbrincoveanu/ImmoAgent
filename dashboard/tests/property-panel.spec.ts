import { expect, test, type Page } from '@playwright/test';

const home = {
  _id: '111111111111111111111112', url: 'https://fixture.invalid/flat', source_enum: 'willhaben',
  title: 'Neuwertige Wohnung mit Terrasse und Lift in Wien', image_url: '/vienna-small.webp',
  address: 'Schottengasse 1, 1010 Wien', bezirk: '1010', coordinate_source: 'exact',
  coordinates: { lat: 48.21225, lon: 16.363872 }, area_m2: 80, rooms: 3, price_total: 360000,
  price_history: [{ price_total: 385000 }], score: 74.7, betriebskosten: 179.85, betriebskosten_estimated: true,
  floor: 0, lift_present: false, available_from: '01.02.2027', special_features: ['Terrasse', 'Keller'],
  balcony_terrace: 1, infrastructure_distances: { Schule: { raw: 'Schule <250m', distance_m: 250 } },
  score_breakdown: { public_transport: { normalized_score: 83.5, weight: 0.1 }, condition: 61, other: {} },
};
const path = '**/api/listings/' + home._id;

async function fixtures(page: Page) {
  for (const feed of ['top', 'map']) {
    await page.route('**/api/listings/' + feed + '**', r => r.fulfill({ json: { listings: [home], inventoryTotal: 1, nextOffset: null } }));
  }
  await page.route(path + '/comparables', r => r.fulfill({ json: { comparables: [] } }));
  await page.route(path + '/zone-stats', r => r.fulfill({ json: {
    district: '1010', total_in_district: 12, avg_price: 400000, avg_price_per_m2: 6000,
    this_listing: { price_per_m2: 4500, price_per_m2_vs_avg_pct: -25, price_vs_avg_pct: -10 },
    matching_budget: 7,
  } }));
  await page.route('**/api/district-trend/1010', r => r.fulfill({ json: { months: [
    { ym: '2026-03', count: 15, avg_price: 315000 }, { ym: '2026-04', count: 8, avg_price: 335000 },
  ] } }));
  await page.route(new RegExp('/api/listings/' + home._id + '(?:\\?.*)?$'), r => {
    const family = new URL(r.request().url()).searchParams.get('profile') === 'growing_family';
    return r.fulfill({ json: { ...home, profile: family ? 'growing_family' : 'default', score: family ? 74.7 : 69 } });
  });
}

test('the property summary keeps the search profile, actions and keyboard focus', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', e => errors.push(e));
  await fixtures(page);
  await page.goto('/dashboard?profile=growing_family&ltv=90&dest_name=Private');
  const card = page.getByRole('link', { name: home.title });
  await expect(page.getByRole('article').filter({ hasText: home.title })).toContainText('€360,000');
  await card.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Property details' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Original listing' })).toHaveAttribute('href', home.url);
  await expect(panel.getByRole('link', { name: 'Full page' })).toHaveAttribute('href',
    '/dashboard/listings/' + home._id + '?ltv=90&fees_pct=11&rate=3.8&profile=growing_family');
  await expect(panel).toContainText('74.7');
  await expect(panel.getByTestId('directions-link')).toHaveAttribute('href', /maps\/search\//);
  await expect(panel).toContainText('Ground floor');
  await expect(panel).toContainText('LiftNo');
  await expect(panel).toContainText('Balcony or terraceYes');
  await expect(panel).toContainText('Schule< 250 m');
  await expect(panel).toContainText('Est. €179.85');
  await expect(panel).toContainText('Growing Family score 74.7');
  await expect(panel.getByText('Scoring factors')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Enlarge photo' }).click();
  await expect(page.getByRole('dialog', { name: 'Property photo' })).toBeVisible();
  const closePhoto = page.getByRole('button', { name: 'Close photo' });
  await expect(closePhoto).toBeFocused();
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(closePhoto).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('button', { name: 'Enlarge photo' })).toBeFocused();
  await panel.getByRole('button', { name: 'Financing' }).press('Enter');
  await page.keyboard.press('Tab');
  const limits = panel.getByRole('button', { name: 'Show fees and limits' });
  await expect(limits).toBeFocused();
  await expect(panel.getByTestId('bank-financing-panel')).toContainText(
    'Illustrative 20-year fixed rates. Payments assume the same rate over the full 30-year term with 10% down.');
  await limits.click();
  await expect(panel.getByTestId('bank-rate-bawag')).toContainText('fee');
  await page.keyboard.press('Escape');
  await expect(card).toBeFocused();
  await expect(page).toHaveURL(/profile=growing_family/);
  expect(errors).toEqual([]);
});

test('Ask Muse copies the edited task with the original ad and opens a clean Muse tab', async ({ page, context }) => {
  await fixtures(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.route('https://muse.ai/**', route => route.fulfill({ contentType: 'text/html', body: 'Muse' }));
  await page.goto('/dashboard?profile=growing_family&ltv=90&dest_name=Private&token=secret');
  await page.getByRole('link', { name: home.title }).click();
  const ask = page.getByRole('button', { name: 'Ask Muse' });
  await ask.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Ask Muse' });
  const note = dialog.getByLabel('Instructions for Muse');
  await expect(note).toHaveValue(/owner or agent in German.*interested.*viewing times/);
  await note.fill('   ');
  const copy = dialog.getByRole('button', { name: 'Copy & open Muse' });
  await expect(copy).toBeDisabled();
  await dialog.getByRole('button', { name: 'Reset' }).click();
  await expect(note).toHaveValue(/owner or agent/);
  await note.fill('Ask if I can visit on Friday.');
  const popup = page.waitForEvent('popup');
  await copy.click();
  const muse = await popup;
  await expect(muse).toHaveURL('https://muse.ai/');
  await muse.close();
  await page.bringToFront();
  await expect(dialog.getByRole('status')).toContainText('Request copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'Ask if I can visit on Friday.\n\n1010 Wien · 3 rooms · 80 m² · €360,000\n' + home.url);
  await page.keyboard.press('Escape');
  await expect(ask).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Property details' })).toBeVisible();
});

test('Email Muse prepares the edited request for one Muse address and only remembers it on request', async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/dashboard?ltv=90&dest_name=Private&token=secret');
  await page.getByRole('link', { name: home.title }).click();
  const ask = page.getByRole('button', { name: 'Ask Muse' });
  const dialog = page.getByRole('dialog', { name: 'Ask Muse' });
  const email = dialog.getByLabel('Your Muse address');
  const remember = dialog.getByLabel('Remember on this device');
  const draft = dialog.getByRole('link', { name: 'Open draft' });
  const emailMuse = dialog.getByRole('button', { name: 'Email Muse' });
  await ask.click();
  await emailMuse.click();
  await expect(remember).not.toBeChecked();
  await email.fill('someone@example.org');
  await expect(draft).toHaveCount(0);
  await email.fill('copy?bcc=other@muse.ai');
  await expect(draft).toHaveCount(0);
  await email.fill('flat.fan+viewings@Muse.AI');
  const note = dialog.getByLabel('Instructions for Muse');
  await note.fill(' ');
  await dialog.getByRole('button', { name: 'Other options' }).press('Enter');
  await expect(emailMuse).toBeFocused();
  await emailMuse.press('Enter');
  await expect(email).toBeFocused();
  await expect(draft).toHaveCount(0);
  await note.fill('Früh & spät?\nAsk about flat #2 + parking.');
  await expect(draft).toBeInViewport({ ratio: 1 });
  const url = new URL((await draft.getAttribute('href'))!);
  expect(url.protocol).toBe('mailto:');
  expect(url.pathname).toBe('flat.fan%2Bviewings@muse.ai');
  const summary = '1010 Wien · 3 rooms · 80 m² · €360,000';
  expect([...url.searchParams]).toEqual([
    ['subject', 'Property enquiry · ' + summary],
    ['body', 'Früh & spät?\r\nAsk about flat #2 + parking.\r\n\r\n' + summary + '\r\n' + home.url],
  ]);
  // Keep the test inside the browser instead of launching a real mail client.
  await page.evaluate(() => document.addEventListener('click', event => {
    if ((event.target as Element).closest('a[href^="mailto:"]')) event.preventDefault();
  }));
  await draft.click();
  await page.keyboard.press('Escape');
  await ask.click();
  await emailMuse.click();
  await expect(email).toBeEmpty();
  await email.fill('flat.fan@muse.ai');
  await remember.check();
  await draft.click();
  await page.keyboard.press('Escape');
  await ask.click();
  await expect(email).toHaveValue('flat.fan@muse.ai');
  await expect(note).toHaveValue(/owner or agent/);
  await remember.uncheck();
  await page.keyboard.press('Escape');
  await ask.click();
  await expect(emailMuse).toBeVisible();
});

test('sharing a provider homepage identifies the selected flat and handles cancellation', async ({ page }) => {
  await fixtures(page);
  const provider = 'https://fixture.invalid/';
  const listing = 'https://immo-wien.xyz/dashboard/listings/' + home._id;
  await page.route(path, route => route.fulfill({ json: {
    ...home, is_genossenschaft: true, coop_kind: 'mygewo', builder_url: provider,
    url: 'https://mygewo.at/offer/123', price_total: 465.18, own_funds: 13000,
  } }));
  const shares: ShareData[] = [];
  await page.exposeFunction('captureShare', (data: ShareData) => shares.push(data));
  await page.addInitScript(() => {
    navigator.share = async data => {
      const count = await (window as typeof window & { captureShare(data?: ShareData): Promise<number> }).captureShare(data);
      if (count === 1) throw new DOMException('Cancelled', 'AbortError');
    };
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/dashboard/map?genossenschaft=true');
  const card = page.getByTestId('slim-listing-card').first();
  await card.click();
  await card.click();
  const ask = page.getByRole('button', { name: 'Ask Muse' });
  await expect(ask).toBeInViewport({ ratio: 1 });
  await ask.click();
  const dialog = page.getByRole('dialog', { name: 'Ask Muse' });
  const share = dialog.getByRole('button', { name: 'Share…' });
  await share.click();
  await expect.poll(() => shares.length).toBe(1);
  expect(shares[0].text).toContain('co-op provider');
  expect(shares[0].text).toContain(`€465.18 / month\nListing ${listing}\nProvider ${provider}`);
  expect(shares[0].text).not.toMatch(/mygewo|13,000/);
  await expect(dialog.getByRole('status')).not.toContainText(/failed|copied/i);
  await dialog.getByLabel('Instructions for Muse').fill('Ask about eligibility.');
  await share.click();
  await expect.poll(() => shares[1]).toEqual({
    text: `Ask about eligibility.\n\n1010 Wien · 3 rooms · 80 m² · €465.18 / month\nListing ${listing}\nProvider ${provider}`,
  });
  await dialog.getByRole('button', { name: 'Close Muse request' }).click();
  await expect(ask).toBeFocused();
});

test('Share copies a clean listing link with a mouse and opens the share sheet on a phone', async ({ page, browser, baseURL }) => {
  const link = 'https://immo-wien.xyz/dashboard/listings/' + home._id;
  await fixtures(page);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/dashboard?ltv=90&dest_name=Private&token=secret');
  await page.getByRole('link', { name: home.title }).click();
  const panel = page.getByRole('dialog', { name: 'Property details' });
  await panel.getByRole('button', { name: 'Share listing' }).click();
  await expect(panel.getByRole('button', { name: 'Link copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

  const phone = await browser.newPage({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 320, height: 568 } });
  await fixtures(phone);
  const shares: ShareData[] = [];
  await phone.exposeFunction('captureShare', (data: ShareData) => { shares.push(data); });
  await phone.addInitScript(() => {
    navigator.share = data => (window as typeof window & { captureShare(data?: ShareData): Promise<void> }).captureShare(data);
  });
  await phone.goto('/dashboard?ltv=90&dest_name=Private&token=secret');
  await phone.getByRole('link', { name: home.title }).tap();
  const toolbar = phone.getByRole('dialog', { name: 'Property details' }).locator('header');
  await expect(toolbar.getByRole('link', { name: 'Original listing' })).toBeInViewport({ ratio: 1 });
  expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await toolbar.getByRole('button', { name: 'Share listing' }).tap();
  await expect.poll(() => shares.map(share => share.url)).toEqual([link]);
  await phone.close();
});

test('a broken listing photo falls back to the same image in the summary and viewer', async ({ page }) => {
  await fixtures(page);
  await page.route(path, route => route.fulfill({ json: {
    ...home, image_url: '/missing-panel-photo.jpg', minio_image_path: home.image_url,
  } }));
  await page.route('**/missing-panel-photo.jpg', route => route.fulfill({ status: 404 }));
  await page.goto('/dashboard?sort=score_desc');
  await page.getByRole('link', { name: home.title }).click();
  await page.getByText('Scoring factors').click();
  await expect(page.getByRole('dialog')).toContainText('83.5');
  const expand = page.getByRole('button', { name: 'Enlarge photo' });
  await expect(expand.locator('img')).toHaveAttribute('src', home.image_url);
  await expand.click();
  const viewer = page.getByRole('dialog', { name: 'Property photo' });
  await expect(viewer.getByRole('img', { name: home.title })).toHaveAttribute('src', home.image_url);
});

test('narrow screens keep the price, room count and original link in view with section shortcuts', async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/dashboard?sort=score_desc');
  await page.getByRole('link', { name: home.title }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('€360,000', { exact: true }).first()).toBeInViewport({ ratio: 1 });
  await expect(panel.getByText('3 rooms')).toBeInViewport({ ratio: 1 });
  for (const [label, target] of [
    ['Area', 'address-detail'], ['Financing', 'financing-estimate'], ['Market', 'district-comparison'],
  ]) {
    const button = panel.getByRole('button', { name: label, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-current', 'location');
    await expect(panel.getByTestId(target)).toBeInViewport();
    await expect(panel.getByRole('link', { name: 'Original listing' })).toBeInViewport({ ratio: 1 });
    expect(await panel.evaluate(el => Array.from(el.querySelectorAll('*')).filter(node =>
      node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === 'visible'
    ).map(node => node.tagName))).toEqual([]);
  }
  const comparison = panel.getByTestId('district-comparison');
  await expect(comparison).toContainText('Price per m² · 25% below district average');
  await expect(comparison).toContainText('Total asking price10% below district average');
  await panel.getByText('Monthly prices').click();
  const march = panel.getByRole('row', { name: /2026-03/ });
  await expect(march).toContainText('15');
  await expect(march).toContainText('€315,000');
  await panel.getByRole('button', { name: 'Details', exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name: 'Apartment' })).toBeInViewport({ ratio: 1 });
  await panel.getByRole('heading', { name: 'Apartment' }).hover();
  await page.mouse.wheel(0, 10000);
  await expect(panel.getByRole('button', { name: 'Market' })).toHaveAttribute('aria-current', 'location');
  await page.mouse.wheel(0, -10000);
  await expect(panel.getByRole('button', { name: 'Details', exact: true })).toHaveAttribute('aria-current', 'location');
  await panel.getByRole('button', { name: 'Back to dashboard' }).click();
  await expect(panel).toHaveCount(0);
});

test('district trends need at least two months with positive prices', async ({ page }) => {
  await fixtures(page);
  const trend = '**/api/district-trend/1010';
  const zero = { ym: '2026-02', count: 3, avg_price: 0 };
  await page.route(trend, route => route.fulfill({ json: { months: [
    zero, { ym: '2026-03', count: 4, avg_price: 320000 }, { ym: '2026-04', count: 5, avg_price: 400000 },
  ] } }));
  await page.route(trend, route => route.fulfill({ json: { months: [
    zero, { ...zero, ym: '2026-03' },
  ] } }), { times: 1 });
  await page.goto('/dashboard?sort=score_desc');
  const card = page.getByRole('link', { name: home.title });
  const panel = page.getByRole('dialog', { name: 'Property details' });
  await card.click();
  await panel.getByRole('button', { name: 'Market' }).click();
  await expect(panel.getByTestId('district-comparison')).toBeVisible();
  await expect(panel.getByText('Loading trend…')).toHaveCount(0);
  await expect(panel.getByTestId('district-trend-chart')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await card.click();
  await expect(panel.getByTestId('district-trend-pct')).toContainText('+25.0%');
  await expect(panel.getByTestId('bar-2026-02')).toHaveCount(0);
});

test('map details return to the selected home, even with missing photos or an inconclusive availability check', async ({ page }) => {
  await fixtures(page);
  await page.route(path, r => r.fulfill({ json: { ...home, image_url: null, score_breakdown: null } }));
  await page.route(path + '/check', r => r.fulfill({ json: { url_is_valid: null } }));
  await page.goto('/dashboard/map?sort=score_desc');
  await page.getByTestId('slim-listing-card').first().click();
  const trigger = page.getByTestId('view-listing-cta');
  await trigger.click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: home.title })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Enlarge photo' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Check availability' }).click();
  await expect(panel).toContainText('Couldn’t confirm availability');
  await panel.getByRole('button', { name: 'Back to map' }).click();
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('selected-card')).toContainText(home.title);
  await page.getByTestId('selected-close').click();
  await expect(page.getByTestId('selected-card')).toHaveCount(0);
});

test('closing a loading property cancels its request and keeps the next home selected', async ({ page }) => {
  await fixtures(page);
  const next = { ...home, _id: '111111111111111111111113', title: 'Second apartment', bezirk: '02' };
  await page.route('**/api/listings/top**', r => r.fulfill({ json: { listings: [home, next], inventoryTotal: 2, nextOffset: null } }));
  await page.route('**/api/listings/' + next._id, r => r.fulfill({ json: next }));
  await page.route('**/api/listings/' + next._id + '/*', r => r.fulfill({ json: {} }));
  await page.route('**/api/district-trend/1020', r => r.fulfill({ json: { months: [] } }));
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    await held;
    await route.fulfill({ json: home });
  });
  await page.goto('/dashboard?sort=score_desc');
  const pending = page.waitForRequest(path);
  await page.getByRole('link', { name: home.title }).click();
  const first = await pending;
  const cancelled = page.waitForEvent('requestfailed', req => req === first);
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Back to dashboard' }).click();
  await page.getByRole('link', { name: next.title }).click();
  await expect(panel.getByRole('heading', { name: next.title })).toBeVisible();
  release();
  await cancelled;
  await expect(panel).toContainText('1020 Leopoldstadt');
  await expect(panel).not.toContainText(home.title);
});

test('directions preserve zero coordinates and skip invalid district data', async ({ page }) => {
  await fixtures(page);
  await page.route(path, r => r.fulfill({ json: { ...home, bezirk: '9999', coordinate_source: 'exact' } }));
  await page.goto('/dashboard?dest_lat=0&dest_lon=0');
  await page.getByRole('link', { name: home.title }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByTestId('directions-link')).toHaveAttribute('href', /destination=0,0&/);
  await expect(panel).not.toContainText('9999');
  await expect(panel).toContainText('No district comparison available.');
});

test('a failed detail request can be retried without losing the result list', async ({ page }) => {
  await fixtures(page);
  let attempts = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, json: { error: 'Database unavailable' } });
    await held;
    return route.fulfill({ json: home });
  });
  await page.goto('/dashboard?sort=score_desc');
  await page.getByRole('link', { name: home.title }).click();
  const panel = page.getByRole('dialog');
  const retry = panel.getByRole('button', { name: 'Try again' });
  await retry.click();
  await expect(panel.getByRole('status')).toContainText('Loading property details');
  await expect(retry).toHaveCount(0);
  release();
  await expect(panel.getByRole('heading', { name: home.title })).toBeVisible();
  expect(attempts).toBe(2);
  await page.mouse.click(6, 6);
  await expect(panel).toHaveCount(0);
});

test('co-op transfers separate rent from capital and exclude purchase estimates', async ({ page }) => {
  await fixtures(page);
  await page.route(path, r => r.fulfill({ json: {
    ...home, is_genossenschaft: true, coop_kind: 'private_transfer', price_total: null, own_funds: 13000,
    url: 'javascript:void(0)', image_url: '/missing-property.webp', coordinate_source: 'district',
  } }));
  await page.route('**/missing-property.webp', r => r.fulfill({ contentType: 'image/webp', body: 'broken image' }));
  const requests: string[] = [];
  page.on('request', r => { if (/rent-estimate|zone-stats|comparables/.test(r.url())) requests.push(r.url()); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/map?genossenschaft=true');
  const card = page.getByTestId('slim-listing-card').first();
  await card.click();
  await card.click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('Rent on request')).toBeInViewport();
  await expect(panel.getByText('€13,000', { exact: true })).toBeInViewport();
  await expect(panel.getByRole('button', { name: 'Enlarge photo' })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Original listing' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Ask Muse' })).toHaveCount(0);
  await expect(panel.getByTestId('financing-estimate')).toHaveCount(0);
  await expect(panel.getByTestId('directions-link')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('removed properties and failed availability checks have distinct messages', async ({ page }) => {
  await fixtures(page);
  await page.route(path, r => r.fulfill({ status: 404, json: { error: 'Not found' } }), { times: 1 });
  await page.route(path + '/check', r => r.fulfill({ json: { url_is_valid: false } }));
  await page.goto('/dashboard?sort=score_desc');
  const card = page.getByRole('link', { name: home.title });
  await card.click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('alert')).toContainText('no longer available');
  await page.keyboard.press('Escape');
  await card.click();
  await panel.getByRole('button', { name: 'Check availability' }).click();
  await expect(panel.getByText('Original listing unavailable')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Ask Muse' })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Original listing' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Check again' })).toHaveCount(0);
});

test('the co-op panel links directly to the provider and never compares rent with past fees', async ({ page }) => {
  await fixtures(page);
  const provider = 'https://fixture.invalid/reserve';
  await page.route(path, r => r.fulfill({ json: {
    ...home, is_genossenschaft: true, coop_kind: 'mygewo', price_total: 465.18, own_funds: 13410,
    deposit_eur: 1395.54, provider_checked_at: '2026-12-21T12:00:00Z',
    url: 'https://mygewo.at/genossenschaftswohnungen/angebot/123', builder_url: provider, bautraeger: 'Housing association',
  } }));
  await page.goto('/dashboard/map?genossenschaft=true');
  await page.getByTestId('slim-listing-card').first().click();
  await page.getByTestId('view-listing-cta').click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('€465.18')).toBeVisible();
  await expect(panel.getByTestId('price-drop-badge')).toHaveCount(0);
  await expect(panel.getByText('Housing association')).toBeVisible();
  await expect(panel.getByText('+ €1,395.54 deposit')).toBeVisible();
  await expect(panel.getByText('Last checked').locator('..')).toContainText('21 Dec 2026');
  await expect(panel.getByRole('link', { name: 'Visit provider' })).toHaveAttribute('href', provider);
  await expect(panel.locator('a[href*="mygewo.at"]')).toHaveCount(0);
});

test('the panel browses every photo by button, key and swipe, and skips broken ones', async ({ page }) => {
  await fixtures(page);
  await page.route('**/gallery/*.webp', r => r.request().url().includes('broken')
    ? r.fulfill({ status: 404 }) : r.fulfill({ path: 'public/vienna-small.webp', contentType: 'image/webp' }));
  await page.route(new RegExp('/api/listings/' + home._id + '(?:\\?.*)?$'), r => r.fulfill({ json: {
    ...home, photos: ['/gallery/1.webp', '/gallery/broken.webp', '/gallery/2.webp', '/gallery/3.webp'] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard?ltv=90');
  await page.getByRole('link', { name: home.title }).click();
  const panel = page.getByRole('dialog', { name: 'Property details' });
  const enlarge = panel.getByRole('button', { name: 'Enlarge photo' });
  const shown = enlarge.locator('img');
  await expect(shown).toHaveAttribute('src', '/gallery/1.webp');
  await expect(panel.getByRole('status').filter({ hasText: 'Photo 1 / 4' })).toBeVisible();
  await panel.getByRole('button', { name: 'Next photo' }).click();
  await expect(shown).toHaveAttribute('src', '/gallery/2.webp');
  await expect(panel.getByRole('status').filter({ hasText: 'Photo 2 / 3' })).toBeVisible();
  await shown.evaluate(image => {
    const at = (clientX: number) => [new Touch({ identifier: 1, target: image, clientX, clientY: 100 })];
    image.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: at(300), changedTouches: at(300) }));
    image.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: at(120) }));
  });
  await expect(shown).toHaveAttribute('src', '/gallery/3.webp');

  await enlarge.click();
  const viewer = page.getByRole('dialog', { name: 'Property photo' });
  await expect(viewer.getByRole('button', { name: 'Close photo' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(viewer.locator('img')).toHaveAttribute('src', '/gallery/1.webp');
  await page.keyboard.press('Shift+Tab');
  await expect(viewer.getByRole('button', { name: 'Next photo' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(viewer.getByRole('button', { name: 'Close photo' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(shown).toHaveAttribute('src', '/gallery/1.webp');
});
