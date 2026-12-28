import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { MongoClient, type Collection } from 'mongodb';
import { randomUUID } from 'node:crypto';

const test = base.extend<{ data: { homes: Collection; run: string; url: string } }>({
  data: async ({ baseURL }, use) => {
    test.skip(!baseURL?.includes('localhost'), 'isolated fixtures only');
    const db = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
    const homes = db.db('immo').collection('listings');
    const run = randomUUID();
    try {
      await use({ homes, run, url: 'https://fixture.invalid/' + run });
    } finally {
      await homes.deleteMany({ run });
      await db.close();
    }
  },
});

async function checkOverview(page: Page, overview: Locator) {
  for (const [width, height] of [
    [320, 568], [375, 667], [390, 664], [390, 844], [568, 320],
    [844, 390], [768, 1024], [1024, 640], [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(overview).toBeInViewport({ ratio: 1 });
    const media = overview.getByRole('button', { name: /Enlarge/ });
    if (await media.count()) await expect(media).toBeInViewport({ ratio: 1 });
    await expect(overview.getByRole('link', { name: /Original listing|Visit provider/ })).toBeVisible();
    await expect(overview.getByRole('link', { name: 'Back to Dashboard' })).toHaveText('Dashboard');
    for (const link of await overview.getByRole('link').all()) {
      await expect(link).toBeInViewport({ ratio: 1 });
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await link.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      })).toBe(true);
    }
  }
}

async function musePrompt(overview: Locator) {
  const href = new URL((await overview.getByRole('link', { name: 'Ask Muse' }).getAttribute('href'))!);
  expect(href.origin + href.pathname).toBe('https://muse.ai/chat');
  expect([...href.searchParams.keys()]).toEqual(['prompt']);
  return href.searchParams.get('prompt');
}

test('listing details put the photo, costs and provider first, with an aerial fallback only for verified entrances', async ({ page, data }) => {
  const { homes, run, url } = data;
  const index = 'https://mygewo.at/genossenschaftswohnungen/angebot/' + run;
  const address = 'Inzersdorfer Straße 60, 1100 Wien';
  const home = {
    run, is_genossenschaft: true, coop_kind: 'mygewo', bezirk: '1100', address, rooms: 2, area_m2: 45,
    price_total: 465.18, own_funds: 13410, bautraeger: 'SOZIALBAU AG', buyable: false, available_from: '01.02.2027',
    title: address + ' – 2 Zimmer · 45 m² · SOZIALBAU AG', builder_url: 'https://fixture.invalid/provider',
    image_url: '/missing-photo.jpg',
  };
  const { insertedIds } = await homes.insertMany([
    { ...home, url: index, minio_image_path: '/vienna-small.webp', lift_present: true, floor: 0,
      special_features: ['Balkon'], free_area_m2: 5.2, kitchen_included: false,
      deposit_eur: 4028.1, abloese_eur: 9817, provider_checked_at: new Date('2026-12-21T12:00:00Z') },
    { ...home, url: url + '/no-photo', image_url: 'https://mygewo.at/data/pub/prospect/img/interessentenweb_slider_1.png' },
    { run, url: url + '/transfer', bezirk: '1100', is_genossenschaft: true,
      coop_kind: 'private_transfer', price_total: 26000, abloese_eur: 25000, coordinate_source: 'publisher',
      coordinates: { lat: 48.17, lon: 16.36 }, image_url: '/missing-photo.jpg' },
  ]);
  await page.route('**/missing-photo.jpg', route => route.fulfill({ status: 404 }));
  let tileRequests = 0;
  await page.route('https://maps.wien.gv.at/wmts/**', route => {
    tileRequests++;
    return route.fulfill({
      path: 'public/vienna-small.webp', contentType: 'image/webp', headers: { 'cache-control': 'no-store' },
    });
  });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 390, height: 844 });
  const path = '/dashboard/listings/' + insertedIds[0];
  await page.goto(path + '?ltv=90&district=1100&token=private');
  const main = page.getByRole('main');
  const overview = main.getByRole('region', { name: 'Listing overview' });
  const image = main.getByRole('button', { name: 'Enlarge listing photo' });
  await expect(overview.locator('img')).toHaveAttribute('src', '/vienna-small.webp');
  await expect(overview.locator('img')).toBeInViewport({ ratio: 1 });
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Inzersdorfer Straße 60');
  await expect(main.getByTestId('address-detail')).toContainText('1100 Wien · Favoriten');
  await expect(main.getByText('2 rooms')).toBeInViewport();
  await expect(main.getByText('45 m²')).toBeInViewport();
  await expect(main.getByText('€465.18')).toBeInViewport();
  await expect(main.getByText('€13,410')).toBeInViewport();
  await expect(main.getByText('Ground floor')).toBeVisible();
  await expect(main.getByText('Balkon')).toBeVisible();
  await expect(main.getByText('5.2 m²')).toBeVisible();
  await expect(main.getByText('Lift', { exact: true }).locator('..')).toContainText('Yes');
  await expect(main.getByText('Kitchen included').locator('..')).toContainText('No');
  await expect(main.getByText('SOZIALBAU AG', { exact: true })).toBeVisible();
  const provider = main.getByRole('link', { name: 'Visit provider' });
  await expect(provider).toHaveAttribute('href', home.builder_url);
  await expect(provider).toBeInViewport();
  await expect(main.locator('a[href*="mygewo.at"]')).toHaveCount(0);
  const dashboard = overview.getByRole('link', { name: 'Back to Dashboard' });
  await expect(dashboard).toHaveAttribute('href', '/dashboard');
  await expect(overview).toContainText('01.02.2027');
  await expect(overview).toContainText('€10.34');
  await expect(overview).toContainText('+ €4,028.10 deposit · + €9,817 Ablöse');
  const row = (label: string) => main.getByText(label, { exact: true }).locator('..');
  await expect(row('Deposit')).toContainText('€4,028.10');
  await expect(row('Improvements (Investitionsablöse)')).toContainText('€9,817');
  await expect(row('Last checked')).toContainText('21 Dec 2026 · provider’s page');
  await expect(row('Purchase option')).toContainText('No');
  await expect(overview.getByRole('link', { name: 'Back to co-ops' })).toHaveAttribute('href', '/coop');
  await checkOverview(page, overview);
  await page.setViewportSize({ width: 390, height: 844 });
  await main.getByRole('button', { name: 'Share listing' }).click();
  await expect(main.getByRole('button', { name: 'Link copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://immo-wien.xyz' + path);
  // The provider's link may be a shared homepage, so the request also names our page for this flat.
  expect(await musePrompt(overview)).toContain('\n\n1100 Wien · 2 rooms · 45 m² · €465.18 / month\n'
    + 'Listing https://immo-wien.xyz' + path + '\nProvider ' + home.builder_url);
  await image.click();
  await expect(page.getByRole('dialog').getByRole('img')).toHaveAttribute('src', '/vienna-small.webp');
  await page.keyboard.press('Escape');
  await expect(image).toBeFocused();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const rent = await main.getByText('€465.18').boundingBox();
    const contribution = await main.getByText('€13,410').boundingBox();
    expect(rent?.y).toBe(contribution?.y);
  }

  await page.goto('/dashboard/listings/' + insertedIds[1]);
  await expect(row('Deposit')).toContainText('Unknown. Ask the provider.');
  await expect(main.getByText('Last checked')).toHaveCount(0);
  const aerial = main.getByRole('button', { name: 'Enlarge aerial view' });
  await expect(aerial).toContainText('Aerial view · Stadt Wien');
  await expect(main.getByTestId('directions-link')).toHaveAttribute('href', /query=48\.1727\d*,16\.3645/);
  const tiles = overview.locator('img[src*="maps.wien.gv.at/wmts/"]');
  await expect(tiles).toHaveCount(9);
  await expect(tiles.nth(4)).toBeInViewport();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await aerial.click();
  await expect(page.getByRole('dialog').locator('img')).toHaveCount(9);
  expect(await tiles.count()).toBe(9);
  await page.getByRole('button', { name: 'Close image' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(aerial).toBeFocused();
  expect(tileRequests).toBe(9);
  await main.getByText('Map data and sources').click();
  await expect(main.getByText(/Entrance coordinates/)).toBeVisible();
  await expect(main.getByRole('link', { name: /Stop data · Wiener Linien/ })).toBeVisible();
  await page.route('https://maps.wien.gv.at/wmts/**', route => route.abort());
  // Start at the overview again. Reload restores the scroll position below the neighborhood map.
  await page.goto('/dashboard/listings/' + insertedIds[1]);
  await expect(aerial).toHaveCount(0);
  await expect(provider).toBeVisible();
  await expect(main.getByRole('link', { name: 'Back to co-ops' })).toBeVisible();
  await checkOverview(page, overview);

  await page.goto('/dashboard/listings/' + insertedIds[2]);
  await expect(row('Payment to outgoing tenant (Ablöse)')).toContainText('€25,000');
  await expect(row('Deposit')).toContainText('Unknown. Check the ad.');
  await expect(overview.getByRole('heading', { level: 1 })).toHaveText('Apartment in Favoriten');
  await expect(main.getByText('Rent on request')).toBeVisible();
  await expect(main.getByText('Not disclosed')).toBeVisible();
  await expect(main).not.toContainText('26,000');
  await expect(main.getByTestId('address-detail')).toContainText('Approximate pin');
  await expect(main.getByTestId('directions-link')).toHaveCount(0);
  await expect(main.getByRole('button', { name: /Enlarge/ })).toHaveCount(0);
  await expect(overview.getByRole('link', { name: 'Original listing' })).toHaveAttribute('href', url + '/transfer');
  await expect(overview.getByRole('link', { name: 'Private transfer' })).toHaveAttribute('href', '/coop/private');
  await checkOverview(page, overview);
});

test('a purchase keeps both links and costs on screen, preserving financing and the full title', async ({ page, data }) => {
  const { homes, run, url } = data;
  const title = 'Helle Altbauwohnung mit Balkon in der Wiener Innenstadt';
  const { insertedId } = await homes.insertOne({
    run, title, url, address: 'Schottengasse 1, 1010 Wien', bezirk: '1010',
    floor_level: 4, balcony_terrace: 0, score_breakdown: { location: { normalized_score: 92 } },
    rooms: 3, area_m2: 76.51, score: 81, price_total: 495000, available_from: '01.02.2027',
    image_url: '/vienna-small.webp', processed_at: Math.floor(Date.now() / 1000),
  });
  const query = '?ltv=80&fees_pct=11&rate=4';
  await page.goto('/dashboard/listings/' + insertedId + query);
  const overview = page.getByRole('region', { name: 'Listing overview' });
  await expect(overview.getByRole('heading', { level: 1 })).toHaveText('Schottengasse 1');
  await expect(page.getByRole('main').getByText(title)).toBeVisible();
  await expect(page).toHaveTitle(title + ' · 76,51 m² · 1010 Wien · Immo-Wien');
  await expect(overview).toContainText('€495,000');
  await expect(overview).toContainText('€6,469.74');
  await expect(page.getByText('Floor', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Features', { exact: true })).toHaveCount(0);
  await expect(overview.getByRole('link', { name: 'Original listing' })).toHaveAttribute('href', url);
  await expect(overview.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', '/dashboard' + query);
  await checkOverview(page, overview);
  await page.getByText('How this score is calculated').click();
  await expect(page.getByText(/Location ·/).first()).toBeVisible();
  // The buyer's cash can lower this home's loan. The search keeps their highest loan share.
  await page.goto('/dashboard/listings/' + insertedId + '?ltv=62.5&max_ltv=80&fees_pct=11&rate=4');
  await expect(page.getByTestId('financing-estimate')).toContainText('62.5% LTV');
  await expect(overview.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', '/dashboard' + query);
});

test('Ask Muse sits at the photo and opens Muse with the request filled in and copied', async ({ browser, baseURL, data }) => {
  const { homes, run, url } = data;
  const { insertedId } = await homes.insertOne({
    run, title: 'Private publisher text', url, address: 'Schottengasse 1, 1010 Wien', bezirk: '1010', rooms: 3, area_m2: 76.51,
    price_total: 495000, image_url: '/vienna-small.webp', processed_at: Math.floor(Date.now() / 1000),
  });
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 },
    permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    await context.route('https://muse.ai/**', route => route.fulfill({ contentType: 'text/html', body: 'Muse' }));
    const page = await context.newPage();
    await page.goto('/dashboard/listings/' + insertedId + '?ltv=80&dest_name=Private&token=secret');
    const overview = page.getByRole('region', { name: 'Listing overview' });
    const muse = overview.getByRole('link', { name: 'Ask Muse' });
    const request = await musePrompt(overview);
    expect(request).toBe('Message the owner or agent in German. Say I’m interested and ask about availability and viewing times. '
      + 'Show me the message before you send it, and ask me before booking or sharing documents.\n\n'
      + '1010 Wien · 3 rooms · 76.51 m² · €495,000\n' + url);
    // On the photo itself, not just somewhere in the overview.
    const photo = overview.getByRole('button', { name: 'Enlarge listing photo' });
    const [button, picture] = [(await muse.boundingBox())!, (await photo.boundingBox())!];
    expect(button.y).toBeGreaterThanOrEqual(picture.y);
    expect(button.y + button.height).toBeLessThan(picture.y + picture.height);

    const opened = context.waitForEvent('page');
    await muse.tap();
    const app = await opened;
    await app.waitForURL('https://muse.ai/**');
    expect(new URL(app.url()).searchParams.get('prompt')).toBe(request);
    await page.bringToFront();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(request);
  } finally {
    await context.close();
  }
});

test('long district and street names keep the provider fallback reachable in landscape', async ({ page, data }) => {
  const { homes, run, url } = data;
  const { insertedId } = await homes.insertOne({
    run, url: 'https://?' + run, builder_url: url, bautraeger: 'LebenswertWohnen',
    address: 'Benedikt-Schellinger-Gasse 2, 1150 Wien', bezirk: '1150',
    is_genossenschaft: true, coop_kind: 'mygewo', buyable: false, rooms: 2, area_m2: 55,
    price_total: 600, own_funds: 13000, first_seen_at: Date.now(), provider_checked_at: new Date('2026-12-21T12:00:00Z'),
    deposit_months: 3, image_url: '/vienna-small.webp',
  });
  await page.goto('/dashboard/listings/' + insertedId);
  const overview = page.getByRole('region', { name: 'Listing overview' });
  await expect(overview).toContainText('Rudolfsheim-Fünfhaus');
  await expect(overview).toContainText('Verified entrance');
  await expect(overview).toContainText('+ 3 months’ rent deposit');
  await expect(overview.getByText('Last checked').locator('..')).toContainText('21 Dec 2026');
  await expect(overview.getByRole('link', { name: 'Visit provider' })).toHaveAttribute('href', url);
  await checkOverview(page, overview);
});

test('one result links publisher histories without inventing cuts between sites', async ({ data, page, request }) => {
  const { homes, run, url } = data;
  const now = Math.floor(Date.now() / 1000);
  const title = 'Sonnige Wohnung mit Balkon ' + run;
  const base = {
    run, property_id: run, title, bezirk: '1010', area_m2: 80, rooms: 3, score: 80,
    image_url: '/vienna-small.webp', first_scraped_at: now - 12 * 86400, processed_at: now - 100,
    price_total: 420000, address: '1010 Wien', source_enum: 'willhaben', url,
  };
  const changedAt = new Date((now - 86400) * 1000);
  const { insertedIds } = await homes.insertMany([
    { ...base, price_checked_at: new Date((now - 20) * 1000),
      price_history: [{ price_total: 460000, recorded_at: changedAt }] },
    { ...base, address: 'Schottengasse 1, 1010 Wien', source_enum: 'findmyhome', url: url + '/second',
      price_total: 395000, processed_at: now - 120, price_checked_at: new Date((now - 5) * 1000) },
    { ...base, source_enum: 'tips', url: url + '/archive', listing_status: 'taken', price_total: 455000 },
    { ...base, source_enum: 'wrong', url: url + '/rental', is_genossenschaft: true, price_total: 350000 },
    { ...base, url: url + '/old', processed_at: now - 90000, first_scraped_at: now - 15 * 86400,
      price_total: 460000, price_history: [
        { price_total: 460000, recorded_at: new Date((now - 3 * 86400) * 1000) },
        { price_total: 445000, recorded_at: new Date((now - 2 * 86400) * 1000) },
      ] },
  ]);
  for (const endpoint of ['top', 'map']) {
    const response = await request.get('/api/listings/' + endpoint + '?district=1010');
    const { listings } = await response.json();
    expect(listings.filter((l: { title: string }) => l.title === title).map((l: { _id: string }) => l._id))
      .toEqual([String(insertedIds[0])]);
  }
  const id = String(insertedIds[0]);
  const detail = await (await request.get('/api/listings/' + id)).json();
  expect(detail.price_sources).toHaveLength(3);
  expect(detail.price_sources[0].asks).toEqual([
    { at: (now - 15 * 86400) * 1000, price: 460000 }, { at: (now - 3 * 86400) * 1000, price: 445000 },
    { at: (now - 2 * 86400) * 1000, price: 460000 }, { at: changedAt.getTime(), price: 420000 },
  ]);
  await page.goto('/dashboard?district=1010');
  await page.getByRole('link', { name: title }).click();
  const panel = page.getByRole('dialog', { name: 'Property details' });
  await expect(panel.getByRole('region', { name: 'Willhaben price history' })).toContainText('−€40,000');
  await expect(panel.getByRole('region', { name: /FindMyHome price history/i })).toContainText('€395,000');
  await expect(panel).not.toContainText('−€25,000');
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto('/dashboard/listings/' + id);
  await expect(page.getByRole('region', { name: 'Willhaben price history' })).toContainText('€460,000');
  await expect(page.getByRole('region', { name: 'Tips Immobilien price history' })).toContainText('Off market');
  const chart = page.getByRole('img', { name: 'Willhaben asking price over time' });
  await expect(chart.locator('title').last()).toContainText('€420,000');
  // Dark Reader recolours strokes, so only opacity keeps the grid fainter than the price line.
  await expect(chart.locator('line').first()).toHaveCSS('stroke-opacity', '0.2');
  // The end dot covers a recent period, so hovering the dot must still name the price.
  expect(await chart.locator('circle').evaluate(el => {
    el.scrollIntoView({ block: 'center' });
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      ?.closest('g')?.querySelector('title')?.textContent;
  })).toContain('€420,000');
  await expect(page.getByRole('link', { name: /FindMyHome/i })).toHaveAttribute('href', url + '/second');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('the purchase panel and full page show the stored gallery in publisher order', async ({ page, request, data }) => {
  const { homes, run } = data;
  const path = '/immobilien/wohnung-' + run.replaceAll('-', '').toUpperCase();
  const photos = [1, 2, 3].map(n => `https://photos.invalid/${run}/${n}.webp`);
  const loaded = new Set<string>();
  await page.route('https://photos.invalid/**', r => {
    loaded.add(r.request().url());
    return r.fulfill({ path: 'public/vienna-small.webp', contentType: 'image/webp' });
  });
  const { insertedId } = await homes.insertOne({
    run, url: 'https://immo.sn.at' + path, source_enum: 'immo_sn', title: 'Helle Wohnung mit Balkon', bezirk: '1210',
    address: '1210 Wien', price_total: 349500, area_m2: 62.5, rooms: 2, image_url: '/vienna-small.webp',
    processed_at: Math.floor(Date.now() / 1000), url_is_valid: true,
  });
  // This paper prints one photo. Its sister paper has the ad's gallery.
  const galleries = homes.db.collection<{ _id: string; photos: string[] }>('listing_photos');
  const _id = 'https://immobilien.nachrichten.at' + path;
  await galleries.insertOne({ _id, photos });
  try {
    expect((await (await request.get('/api/listings/' + insertedId)).json()).photos).toEqual(photos);
    await page.goto('/dashboard?district=1210');
    await page.getByRole('link', { name: 'Helle Wohnung mit Balkon' }).click();
    const panel = page.getByRole('dialog', { name: 'Property details' });
    await panel.getByRole('button', { name: 'Next photo' }).click();
    await expect(panel.getByRole('button', { name: 'Enlarge photo' }).locator('img')).toHaveAttribute('src', photos[1]);

    loaded.clear();
    await page.goto('/dashboard/listings/' + insertedId);
    const main = page.getByRole('main');
    const overview = main.getByRole('region', { name: 'Listing overview' });
    const image = overview.getByRole('img', { name: /^Listing image/, includeHidden: true });
    await expect(image).toHaveAttribute('src', photos[0]);
    // The photos on both sides load before the buyer asks for them.
    await expect.poll(() => [...loaded].sort()).toEqual(photos);
    // Focus on the page itself must not draw lines down both sides.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    await expect(main).toHaveCSS('outline-style', 'none');
    // On a short phone, no other control covers the arrows.
    await page.setViewportSize({ width: 320, height: 568 });
    const box = async (target: Locator) => (await target.boundingBox())!;
    const next = await box(overview.getByRole('button', { name: 'Next photo' }));
    const share = await box(overview.getByRole('button', { name: 'Share listing' }));
    expect(share.y + share.height).toBeLessThanOrEqual(next.y);
    await expect(overview.getByRole('button', { name: 'Enlarge listing photo' }).locator('svg')).toBeHidden();
    await checkOverview(page, overview);
    await overview.getByRole('button', { name: 'Previous photo' }).click();
    await expect(image).toHaveAttribute('src', photos[2]);
    await expect(overview.getByRole('status').filter({ hasText: 'Photo 3 / 3' })).toBeVisible();
    await overview.getByRole('button', { name: 'Enlarge listing photo' }).click();
    const viewer = page.getByRole('dialog', { name: /^Listing photo/ });
    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByRole('img')).toHaveAttribute('src', photos[0]);
    await viewer.getByRole('button', { name: 'Next photo' }).click();
    await expect(viewer.getByRole('img')).toHaveAttribute('src', photos[1]);
  } finally {
    await galleries.deleteOne({ _id });
  }
});

test('road noise links to the night map and shows outdoor bands only for a supported entrance', async ({ page, data }) => {
  const { homes, run, url } = data;
  const home = { run, title: 'Helle Altbauwohnung mit drei Zimmern und Balkon', area_m2: 70, rooms: 3, price_total: 360000,
    source_enum: 'willhaben', image_url: '/vienna-small.webp', processed_at: Math.floor(Date.now() / 1000) };
  const { insertedIds } = await homes.insertMany([
    { ...home, url, bezirk: '1100', address: 'Laxenburger Straße 4' },
    { ...home, url: url + '/copy', bezirk: '1100', address: 'Laxenburger Straße', source_enum: 'findmyhome' },
    { ...home, title: 'Flat with incomplete coverage', url: url + '/gap', bezirk: '1010', address: 'Schottengasse 6–8' },
  ]);
  await page.setViewportSize({ width: 320, height: 812 });
  await page.goto('/dashboard/listings/' + insertedIds[0]);
  const area = page.getByRole('region', { name: 'Neighborhood' });
  await expect(area).toContainText('45–69 dB');
  await expect(area).toContainText('outdoor');
  await expect(area).toContainText('2022');
  await expect(area.getByRole('link', { name: 'www.laerminfo.at' })).toHaveAttribute('href', 'https://www.laerminfo.at/');
  await expect(area.getByRole('link', { name: 'Road noise map' })).toHaveAttribute('href', /cstrasse22_nacht/);
  expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  // A matching ad can supply the missing house number for grouping. It cannot verify noise for the copy.
  const copy = await page.request.get('/api/listings/' + insertedIds[1]);
  expect(await copy.json()).toMatchObject({ address: 'Laxenburger Straße 4', road_noise_night_db: null });
  for (const id of [insertedIds[1], insertedIds[2]]) {
    await page.goto('/dashboard/listings/' + id);
    await expect(area).toBeVisible();
    await expect(area).not.toContainText('dB');
    await expect(area.getByRole('link', { name: 'Road noise map' })).toBeVisible();
  }

  // The dialog loads the same range through the listing API.
  await page.route('**/api/listings/top**', r => r.fulfill({ json: {
    listings: [{ ...home, _id: insertedIds[0], url, bezirk: '1100' }], inventoryTotal: 1, nextOffset: null,
  } }));
  await page.goto('/dashboard?profile=growing_family');
  await page.getByRole('link', { name: home.title, exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Property details' });
  await panel.getByRole('button', { name: 'Area', exact: true }).click();
  await expect(panel).toContainText('45–69 dB');
});

test('a flat with contradictory lift claims stays listed as not stated and never matches the lift filter', async ({ page, request, data }) => {
  const { homes, run, url } = data;
  const ads = [['willhaben', true], ['findmyhome', false], ['immo_sn', undefined]].map(([source_enum, lift_present], i) => ({
    run, url: url + '/' + i, source_enum, title: 'Helle Wohnung', unit_number: '57', address: 'Gudrunstraße 120, 1100 Wien', bezirk: '1100',
    price_total: 254200, area_m2: 45.31, rooms: 2, image_url: '/vienna-small.webp', url_is_valid: true,
    processed_at: Math.floor(Date.now() / 1000) - i * 60, ...(lift_present !== undefined && { lift_present }),
  }));
  const { insertedIds } = await homes.insertMany(ads);
  const ids = Object.values(insertedIds).map(String);
  const found = async (query: string) => {
    const response = await request.get('/api/listings/top?district=1100&' + query);
    expect(response.ok()).toBe(true);
    return (await response.json()).listings.filter((ad: { _id: string }) => ids.includes(ad._id));
  };
  expect(await found('sort=date_desc')).toHaveLength(1);
  expect(await found('sources=willhaben')).toHaveLength(1);
  expect(await found('lift=true')).toEqual([]);
  expect(await found('lift=true&sources=willhaben')).toEqual([]);
  for (const id of ids) {
    await page.goto('/dashboard/listings/' + id);
    await expect(page.getByRole('main').getByText('Lift', { exact: true }).locator('..')).toContainText('Not stated');
  }
  expect((await homes.find({ run }).sort({ url: 1 }).toArray()).map(ad => ad.lift_present)).toEqual([true, false, undefined]);
  // With the contradicting ad gone, the remaining claim counts again.
  await homes.deleteOne({ _id: insertedIds[1] });
  expect(await found('lift=true&sources=willhaben')).toHaveLength(1);
});
