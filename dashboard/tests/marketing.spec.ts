import { test, expect } from './streamed-page';
import { MongoClient } from 'mongodb';
import { randomBytes } from 'node:crypto';

const unique = () => randomBytes(10).toString('hex');

test('plain visits share one home page, and signed-in visits and campaigns get their own', async ({ request }) => {
  const get = async (path: string, cookie = 'immo_user=u_0123456789abcdef01234567') => {
    const response = await request.get(path, { headers: { cookie } });
    expect(response.ok()).toBe(true);
    // Next names its page cache only for shared pages, and sends no cache-control while it renews one.
    return { shared: 'x-nextjs-cache' in response.headers(), cache: response.headers()['cache-control'], html: await response.text() };
  };
  for (const path of ['/', '/de']) {
    expect((await get(path)).shared).toBe(true);
    for (const cookie of ['immo_session=x', '__Host-immo_session=x', 'immo_alerts=x']) {
      expect((await get(path, cookie)).cache).toContain('no-store');
    }
    const campaign = await get(path + '?utm_source=reddit');
    expect(campaign.cache).toContain('no-store');
    expect(campaign.html).toContain('/mcp?utm_source=reddit');
    expect((await get(path)).html).not.toContain('utm_source=');
  }
  expect((await get('/?confirmed=ok')).html).toContain('Alert confirmed');
  expect((await get('/')).html).not.toContain('Alert confirmed');
});

test('legacy public links move to the new host without redirecting API clients', async ({ request }) => {
  const options = { headers: { Host: 'immo-agent-vienna.vercel.app' }, maxRedirects: 0 };
  for (const path of [
    '/', '/de?utm_source=launch', '/de/genossenschaftswohnungen/1220-wien', '/dashboard', '/dashboard/map?district=1100&rooms=2',
    '/coop', '/coop/private?bezirk=1100', '/mcp',
  ]) {
    const response = await request.get(path, options);
    expect(response.status()).toBe(308);
    expect(response.headers().location).toBe('https://immo-wien.xyz' + path);
  }
  const mcp = await request.get('/api/mcp', options);
  expect(mcp.headers().location).toBeUndefined();
});

test('English and German campaign links identify Immo-Wien on the page and in social previews', async ({ page }) => {
  for (const [path, lang] of [['/', 'en'], ['/de', 'de']]) {
    await page.goto(path);
    await expect(page.getByRole('link', { name: 'Immo-Wien', exact: true })).toBeVisible();
    await expect(page).toHaveTitle(/ · Immo-Wien$/);
    if (lang === 'en') await expect(page).toHaveTitle(/apartments for sale and co-op flats/);
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'Immo-Wien');
    for (const [attr, prefix] of [['property', 'og'], ['name', 'twitter']]) {
      await expect(page.locator(`meta[${attr}="${prefix}:title"]`)).toHaveAttribute('content', / · Immo-Wien$/);
      await expect(page.locator(`meta[${attr}="${prefix}:image"]`)).toHaveAttribute('content', `https://immo-wien.xyz/immo-wien-${lang}.png`);
    }
    const card = await page.request.get(`/immo-wien-${lang}.png`);
    expect(card.headers()['content-type']).toBe('image/png');
    const oldCard = await page.request.get(`/coop-${lang}.png`);
    expect((await oldCard.body()).equals(await card.body())).toBe(true);
    const app = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText());
    expect(app.name).toBe('Immo-Wien');
  }
});

test('German campaign links keep the language, canonical URLs and source distinct', async ({ page, request }) => {
  await page.goto('/?utm_source=Wien_Gruppe&unused=drop');
  await expect(page.locator('.beta-rate')).toHaveText('€19 / month');
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/immo-wien-en\.png$/);
  await page.getByRole('link', { name: 'Deutsch' }).click();
  await expect(page).toHaveURL(/\/de\?utm_source=wien_gruppe$/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/immo-wien-de\.png$/);
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', /\/immo-wien-de\.png$/);
  await expect(page.locator('main')).toHaveAttribute('lang', 'de-AT');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://immo-wien.xyz/de');
  await expect(page.locator('link[hreflang=en]')).toHaveAttribute('href', 'https://immo-wien.xyz');
  await expect(page.getByRole('link', { name: 'Pro im Detail' })).toHaveAttribute('href', '/mcp?utm_source=wien_gruppe');
  await expect(page.getByRole('link', { name: 'Pro Suchaufträge und MCP' })).toHaveAttribute('href', '/mcp?utm_source=wien_gruppe');
  await expect(page.getByRole('link', { name: 'English' })).toHaveAttribute('href', '/?utm_source=wien_gruppe');
  expect(await (await request.get('/sitemap-pages.xml')).text()).toContain('<loc>https://immo-wien.xyz/de</loc>');
  await page.goto('/?utm_source=bad%20campaign');
  await expect(page.getByRole('link', { name: 'Deutsch' })).toHaveAttribute('href', '/de');
  await expect(page.getByRole('link', { name: 'Pro alerts and MCP' })).toHaveAttribute('href', '/mcp');
});

test('visitors can check sources and compare costs before the paid offer in either language', async ({ page }) => {
  for (const [path, sources, free] of [
    ['/', 'Browse by source', 'Free without an account: the top 20 homes per search'],
    ['/de', 'Nach Quelle suchen', 'Kostenlos ohne Konto: die 20 besten Treffer je Suche'],
  ]) {
    await page.goto(path);
    await expect(page.locator('#search')).toContainText(free);
    const links = page.getByRole('navigation', { name: sources });
    await expect(links.getByRole('link', { name: 'Willhaben' })).toHaveAttribute('href', '/dashboard?sources=willhaben');
    await expect(links.getByRole('link', { name: 'MyGEWO' })).toHaveAttribute('href', '/coop');
    const report = page.getByRole('link', { name: path === '/' ? 'Report a listing error' : 'Fehler melden' });
    await expect(report).toHaveAttribute('href', path === '/' ? '/legal#contact' : '/legal?lang=de#contact');
    expect((await report.boundingBox())!.y).toBeLessThan((await page.locator('#access').boundingBox())!.y);
  }
});

test('a German waitlist signup requests the localized confirmation and reports the campaign once', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !!process.env.STRIPE_SECRET_KEY, 'isolated waitlist only');
  const dbClient = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = dbClient.db('immo');
  const email = unique() + '@example.org';
  const source = 'de-' + unique();
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/de?utm_source=' + source);
    await expect(page.getByRole('search', { name: 'Wohnungen kaufen' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.beta-rate')).toHaveText('19 € pro Monat');
    await expect(page.locator('.beta-form')).toContainText('Kostenlos und ohne Reservierung. Mit dem Eintrag schließt du kein Abo ab.');
    await expect(page.locator('script[type="application/ld+json"]')).not.toContainText('"price":19');
    await page.getByLabel('E-Mail-Adresse', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Zur Warteliste' }).click();
    await expect(page.getByRole('status')).toContainText('kein Abo');
    expect((await page.request.post('/api/upgrade', { data: { email, source: 'other' } })).ok()).toBe(true);
    expect(await db.collection('upgrade_requests').findOne({ email })).toMatchObject({
      source, language: 'de', monthlyEuro: 19, mail: { receipt: { status: 'pending', attempts: 0 } },
    });
    if (process.env.ADMIN_PASSWORD) {
      await page.goto('/admin/demand');
      await page.getByLabel('Admin password').fill(process.env.ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'View demand' }).click();
      const row = page.getByRole('row').filter({ hasText: source });
      await expect(row.getByRole('cell')).toHaveText([source, /^\d+$/, '1', '1', '100.0', '0', '0']);
    }
  } finally {
    await db.collection('upgrade_requests').deleteOne({ email });
    await db.collection<{ _id: string }>('mcp_funnel').deleteOne({ _id: source });
    await dbClient.close();
  }
});

test('the comparison links to priced co-ops, rotates pairs and excludes transfers and unavailable ads', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated fixtures only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const listings = client.db('immo').collection('listings');
  const fixture = unique();
  const flat = { fixture, is_genossenschaft: true, buyable: false, coop_source: 'bautraeger_direct', bezirk: '1100',
    image_url: '/vienna-small.webp', processed_at: Date.now() / 1000, area_m2: 66.5, rooms: 2, price_total: 878.03, own_funds: 9569.12 };
  try {
    const { insertedIds } = await listings.insertMany([
      flat, { ...flat, price_total: 944.06, own_funds: 18037.50, bezirk: '1110' },
      { ...flat, price_total: 1140, own_funds: 0, bezirk: '1150' },
      { ...flat, image_url: ' ', bautraeger: 'FixtureBau' }, { ...flat, listing_status: 'taken' }, { ...flat, own_funds: null },
      { ...flat, coop_kind: 'private_transfer', transfer_status: 'reserved' },
      { ...flat, coop_kind: 'private_transfer' },
    ].map((row, i) => ({ ...row, url: 'https://fixture.invalid/' + fixture + '/' + i })));
    // New rows would otherwise wait for the homepage's five-minute refresh.
    expect((await page.request.get('/api/listings/top?refresh=1')).ok()).toBe(true);
    await page.goto('/visit');
    const compare = page.locator('#compare');
    await expect(compare).toContainText('€66.03');
    await expect(compare).toContainText('€8,468.38');
    await expect(compare).toContainText('€18,037.50');
    const links = compare.locator('tbody a');
    // The newest offer with the same costs wins even when it lacks a photo.
    await expect(links.first()).toHaveAttribute('href', '/dashboard/listings/' + insertedIds[3]);
    await expect(links.first()).toContainText('FixtureBau');
    await expect(links.nth(1)).toHaveAttribute('href', '/dashboard/listings/' + insertedIds[1]);
    await compare.getByRole('button', { name: 'Compare another pair' }).click();
    await expect(links.nth(1)).toHaveAttribute('href', '/dashboard/listings/' + insertedIds[2]);
    await expect(compare.locator('tbody tr').last().locator('td').last()).toHaveText('€0');
    await page.goto('/de/visit');
    await expect(compare).toContainText('66,03');
    // The scrapers cannot clear the shared details, so the page must notice a new rent, even by cents.
    await listings.updateMany({ fixture, price_total: 878.03 }, { $set: { price_total: 878.90 } });
    await page.reload();
    await expect(compare).toContainText('65,16');
    for (const width of [320, 375, 390, 720, 768, 821, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await listings.updateMany({ fixture }, { $set: { url_is_valid: false } });
    await page.reload();
    await expect(compare).toContainText('Finanzierungsbeitrag');
    await expect(compare.locator('table')).toHaveCount(0);
    expect((await page.request.get('/api/listings/top?refresh=1')).ok()).toBe(true);
    await page.reload();
    await expect(compare.locator('table')).toHaveCount(0);
    await expect(compare).toContainText('Finanzierungsbeitrag');
    await page.getByRole('button', { name: 'Suchauftrag', exact: true }).click();
    await expect(page.getByText('Fiktives Beispiel')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Zur Wohnung' })).toHaveCount(0);
  } finally {
    await listings.deleteMany({ fixture });
    await client.close();
  }
});
