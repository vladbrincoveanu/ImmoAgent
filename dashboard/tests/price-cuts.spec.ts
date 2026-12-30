import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';

const prefix = `https://fixture.invalid/price-cuts/${Date.now()}/`;
const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/immo');
const listings = () => client.db('immo').collection('listings');
const yesterday = new Date(Date.now() - 86_400_000);

function ad(name: string, before: number, price: number, extra = {}) {
  return { url: prefix + name, title: 'Price cut fixture ' + name, image_url: '/vienna-small.webp', source_enum: 'willhaben',
    bezirk: '1180', rooms: 2, area_m2: 52, price_total: price, listing_status: 'active',
    first_scraped_at: new Date(Date.now() - 20 * 86_400_000), processed_at: Date.now() / 1000,
    price_history: [{ price_total: before, recorded_at: yesterday }], ...extra };
}

test.beforeAll(async ({ request }) => {
  await client.connect();
  await listings().insertMany([
    ad('small', 315000, 299000, { property_id: prefix + 'linked' }),
    // Only the link shows that this is the same home: its earlier price differed.
    ad('same-home', 312000, 299000, { source_enum: 'immo_kurier', property_id: prefix + 'linked' }),
    // A let copy's lower price has different terms, so it must not hide the reduction.
    ad('let-copy', 0, 250000, { price_history: [], availability_status: 'rented_unbefristet', property_id: prefix + 'linked',
      description: 'Anlegerpreis: € 299.000 | Eigennutzerpreis: € 315.000' }),
    ad('earlier', 0, 299000, { price_history: [], bezirk: '1210', property_id: prefix + 'catchup',
      first_scraped_at: new Date(Date.now() - 10 * 86_400_000) }),
    ad('catchup', 315000, 299000, { bezirk: '1210', property_id: prefix + 'catchup', source_enum: 'immo_kurier',
      first_scraped_at: new Date(Date.now() - 3 * 86_400_000) }),
    // The same document now holds a different ad.
    ad('repost', 300000, 270000, { bezirk: '1210', relist_events: [{ prior_url: prefix + 'withdrawn', republished_at: yesterday }] }),
    ad('owner', 0, 274800, { bezirk: '1210', price_history: [], property_id: prefix + 'net',
      processed_at: Date.now() / 1000 - 5 * 86_400,
      description: 'Anlegerpreis: € 254.200 netto. Kaufpreis Eigennutzer: € 274.800' }),
    ad('net', 274800, 254200, { bezirk: '1210', source_enum: 'immo_kurier', property_id: prefix + 'net' }),
    ad('large', 319000, 279000, { bezirk: '1200' }), ad('rise', 280000, 299000), ad('reserved', 350000, 310000, { purchase_reserved: true }),
    ad('let', 206000, 180000, { title: 'Betongold - unbefristet vermietet' }),
  ]);
  await request.get('/api/listings/top?refresh=1');
});

test.afterAll(async () => {
  await listings().deleteMany({ url: { $regex: '^' + prefix } });
  await client.close();
});

test('only the representative with a verified price cut is discoverable', async ({ request, page }) => {
  const xml = await (await request.get('/sitemap-purchases.xml')).text();
  for (const name of ['small', 'same-home', 'rise', 'reserved', 'catchup', 'repost', 'net', 'let']) {
    const ad = await listings().findOne({ url: prefix + name });
    const path = '/dashboard/listings/' + ad!._id;
    if (name === 'small') {
      expect(xml).toContain('<loc>https://immo-wien.xyz' + path + '</loc>');
      await page.goto(path + '?utm_source=x_cuts_01');
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://immo-wien.xyz' + path);
      await expect(page.locator('meta[name=robots][content*=noindex]')).toHaveCount(0);
      await expect(page.locator('meta[name=description]')).toHaveAttribute('content', /€315,000.*€299,000/);
      await expect(page.getByRole('heading', { name: 'Asking price down €16,000 (5.1%)' })).toBeVisible();
    } else {
      expect(xml).not.toContain(path);
      if (name !== 'same-home' && name !== 'rise') continue;
      await page.goto(path);
      await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
      await expect(page.locator('link[rel=canonical]')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: /Asking price down/ })).toHaveCount(0);
    }
  }
});

for (const { path, other, heading, row, language } of [
  { path: '/price-cuts', other: '/de/preissenkungen', language: 'en', heading: 'Price cuts on Vienna apartments for sale',
    row: ['Brigittenau', '1200 Vienna', '€319,000', '−12.5%', '€279,000'] },
  { path: '/de/preissenkungen', other: '/price-cuts', language: 'de-AT', heading: 'Preissenkungen bei Eigentumswohnungen in Wien',
    row: ['Brigittenau', '1200 Wien', '319.000', '−12,5 %', '279.000'] },
]) {
  test(`${path} lists recent cuts once with both prices`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(path + '?utm_source=reddit_test');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.locator('main')).toHaveAttribute('lang', language);
    await expect(page.getByTestId('cut-count')).toHaveText('2');
    const rows = page.locator('main li');
    await expect(rows).toHaveCount(2);
    for (const text of row) await expect(rows.first()).toContainText(text);
    await expect(rows.last()).toContainText('Währing');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://immo-wien.xyz' + path);
    await expect(page.locator(`link[rel=alternate][hreflang="${language === 'en' ? 'de-AT' : 'en'}"]`))
      .toHaveAttribute('href', 'https://immo-wien.xyz' + other);
    await expect(page.locator(`a[href="${other}?utm_source=reddit_test"]`)).toBeVisible();
    await rows.first().getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Price cut fixture large');
    expect(errors).toEqual([]);
  });
}

for (const { width, path, name } of [
  { width: 1280, path: '/', name: 'Price cuts' }, { width: 375, path: '/', name: 'Price cuts' },
  { width: 375, path: '/de', name: 'Preissenkungen' },
]) {
  test(`the ${width}px menu on ${path} opens price cuts without an account`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(path);
    if (width < 1000) await page.getByRole('button', { name: /^(Open menu|Menü öffnen)$/ }).click();
    await page.locator('#site-links').getByRole('link', { name, exact: true }).click();
    await expect(page.getByTestId('cut-count')).toHaveText('2');
    await expect(page.locator('#site-links a[aria-current=page]')).toHaveText(name);
  });
}

test('a district survives reload, back, sharing and a language switch', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.goto('/price-cuts?utm_source=reddit_test');
  const district = page.getByLabel('District');
  const count = page.getByTestId('cut-count');
  const lead = page.locator('main p').first();

  await district.selectOption('1180');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/\/price-cuts\?utm_source=reddit_test&district=1180$/);
  await expect(lead).toContainText('1 home in 1180 Währing in the past 14 days. The median cut was 5.1%');
  const row = page.locator('main li');
  await expect(row).toHaveCount(1);
  const saved = await listings().findOne({ url: prefix + 'small' });
  await expect(row.getByRole('link')).toHaveAttribute('href', '/dashboard/listings/' + saved!._id);
  for (const text of ['€315,000', '€299,000', '−5.1%']) await expect(row).toContainText(text);

  await page.reload();
  await expect(district).toHaveValue('1180');
  await expect(count).toHaveText('1');

  const prompt = page.waitForEvent('dialog');
  const click = page.getByRole('button', { name: 'Share page' }).click();
  const dialog = await prompt;
  expect(dialog.defaultValue()).toBe('https://immo-wien.xyz/price-cuts?district=1180');
  await dialog.dismiss();
  await click;

  await district.selectOption('1080');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(lead).toHaveText('We recorded no matching price cuts in 1080 Josefstadt in the past 14 days.');
  await expect(row).toHaveCount(0);
  await page.goBack();
  await expect(district).toHaveValue('1180');
  await expect(count).toHaveText('1');

  await page.getByRole('link', { name: 'Deutsch' }).click();
  await expect(page).toHaveURL(/\/de\/preissenkungen\?district=1180&utm_source=reddit_test$/);
  await expect(lead).toContainText('1 Wohnung in 1180 Währing');
  await page.getByRole('link', { name: 'Bezirk zurücksetzen' }).click();
  await expect(page).toHaveURL(/\/de\/preissenkungen\?utm_source=reddit_test$/);
  await expect(count).toHaveText('2');
  await expect(page.getByLabel('Bezirk')).toHaveValue('');
  await page.goBack();
  await expect(page.getByLabel('Bezirk')).toHaveValue('1180');
  await expect(count).toHaveText('1');
});

test('an investor price on a linked ad is not a price cut', async ({ page }) => {
  await page.goto('/price-cuts?district=1210');
  await expect(page.locator('main p').first()).toHaveText('We recorded no matching price cuts in 1210 Floridsdorf in the past 14 days.');
});
