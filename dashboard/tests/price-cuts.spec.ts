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
    ad('small', 315000, 299000), ad('same-home', 315000, 299000, { source_enum: 'immo_kurier' }),
    ad('large', 319000, 279000, { bezirk: '1200' }), ad('rise', 280000, 299000), ad('reserved', 350000, 310000, { purchase_reserved: true }),
    ad('let', 206000, 180000, { title: 'Betongold - unbefristet vermietet' }),
  ]);
  await request.get('/api/listings/top?refresh=1');
});

test.afterAll(async () => {
  await listings().deleteMany({ url: { $regex: '^' + prefix } });
  await client.close();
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
