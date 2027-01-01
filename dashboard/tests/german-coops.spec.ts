import { test, expect } from './streamed-page';
import { MongoClient, ObjectId, type Document } from 'mongodb';
import { site } from '../lib/site';

const directory = '/de/genossenschaftswohnungen';
const district = directory + '/1220-wien';
const zero = directory + '/ohne-eigenmittel';
const en = '/coop/vienna';
const enDistrict = en + '/1220';
const enZero = en + '/no-upfront-contribution';
const local = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';

test('German and English rental pages share the same eligibility, deduplication and rent rules as the sitemap', async ({ request, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(local), 'local database only');
  const client = await MongoClient.connect(local);
  const listings = client.db('immo').collection('listings');
  const run = new ObjectId().toString();
  const number = Date.now() + '00';
  const unit = (overrides: Document = {}) => ({
    _id: new ObjectId(), run, url: 'https://example.org/' + new ObjectId(), title: 'Wohnung ' + run,
    bezirk: '1220', rooms: 2, area_m2: 60, image_url: '/vienna-small.webp', processed_at: Date.now() / 1000,
    is_genossenschaft: true, buyable: false, price_total: 798.56, own_funds: 2300, ...overrides,
  });
  const transfer = { coop_kind: 'private_transfer', coop_source: 'willhaben', price_total: 55000, monthly_rent_eur: 820.25 };
  const ad = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wien-1220-donaustadt/';
  const olderDuplicate = new ObjectId();
  const rows = [
    unit({ address: 'Beispielweg 5, 1220 Wien', own_funds: 0, processed_at: null,
      availability_result: 'reachable', availability_checked_at: new Date(),
      deposit_eur: 0, abloese_eur: 1000, provider_checked_at: new Date('2026-12-21T12:00:00Z'),
      builder_url: 'https://www.gesiba.at/wohnungen/detail?objektnummer=' + number }),
    unit({ ...transfer, image_url: '', url: ad + 'erste-' + number + '/', own_funds: 0,
      transfer_status: 'reserved', transfer_checked_at: new Date(Date.now() - 86400000) }),
    unit({ price_total: 945, rooms: 3, image_url: null, own_funds: null }),
    unit({ _id: olderDuplicate, image_url: null, builder_url: 'https://gesiba.at/wohnungen/2-zimmer-' + number }),
    unit({ ...transfer, image_url: null, url: ad + 'zweite-' + number, abloese_eur: 25000, transfer_status: 'active', transfer_checked_at: new Date() }),
    unit({ ...transfer, monthly_rent_eur: null }), unit({ ...transfer, transfer_status: 'reserved' }),
    unit({ listing_status: 'taken' }), unit({ buyable: true }), unit({ availability_result: 'removed' }),
    unit({ processed_at: Date.now() - 9 * 86400000 }), unit({ url_is_valid: false }),
    unit({ area_m2: 12 }), unit({ url: 'javascript:alert(1)' }), unit({ bezirk: '1240' }),
    unit({ price_total: 0 }), unit({ coop_source: 'willhaben' }),
    unit({ ...transfer, url: ad + 'stale-' + number, processed_at: Date.now() - 9 * 86400000,
      transfer_status: 'reserved', transfer_checked_at: new Date(Date.now() - 86400000) }),
  ];
  const path = (i: number) => '/dashboard/listings/' + rows[i]._id;
  try {
    await listings.insertMany(rows);
    const pages = await (await request.get('/sitemap-pages.xml')).text();
    for (const slug of [directory, zero, en, enZero]) expect(pages).toContain('<loc>' + site + slug + '</loc>');
    const xml = await (await request.get('/sitemap-rentals.xml')).text();
    for (const slug of [district, enDistrict, path(0), path(1), path(2)]) {
      expect(xml).toContain('<loc>' + site + slug + '</loc>');
    }
    for (const row of rows.slice(3)) expect(xml).not.toContain(String(row._id));
    const reopened = await request.get('/api/listings/' + rows[1]._id);
    expect(reopened.status()).toBe(200);
    expect(await reopened.json()).toMatchObject({ transfer_status: 'active', own_funds: 2300, abloese_eur: 25000 });
    const html = await (await request.get(district)).text();
    expect(html).toContain('href="' + path(0) + '"');
    expect(html).toContain('Gefördert oder freifinanziert');
    expect(html).toContain('Beispiel anwenden');
    for (const [url, facts] of [[district, /3 Angebote.*1220 Wien.*798,56 bis .*945,00 im Monat, Eigenmittel ab .*0,00/],
      [enDistrict, /3 co-op flat listings.*1220 Vienna.*€798\.56 to €945\.00 a month, upfront contribution from €0\.00/]] as const) {
      await page.goto(url);
      await expect(page.locator('meta[name=description]')).toHaveAttribute('content', facts);
    }
    expect(html).not.toContain(path(3));
    expect(html).not.toContain('Wohnung ' + run);
    for (const id of [0, 1]) {
      await page.goto(path(id));
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', site + path(id));
      await expect(page.locator('meta[name=robots][content*=noindex]')).toHaveCount(0);
      await expect(page.locator('meta[name=description]')).toHaveAttribute('content', id ? /820,25.*Miete/ : /798,56.*Miete/);
      await expect(page.locator('main a[href="' + district + '"]')).toBeVisible();
    }
    for (const id of [3, 5, 8, 10]) {
      await page.goto(path(id));
      await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
      await expect(page.locator('link[rel=canonical]')).toHaveCount(0);
    }
    await page.goto(zero);
    const exact = page.locator('main ul').first();
    await expect(exact.locator('a[href="' + path(0) + '"]')).toBeVisible();
    await expect(exact.locator('a[href="' + path(1) + '"]')).toHaveCount(0);
    await expect(exact.locator('a[href="' + path(2) + '"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Alternativen/ })).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(district + '?utm_source=Gruppe&budget=secret');
    await expect(page.locator('main')).toHaveAttribute('lang', 'de-AT');
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', site + district);
    await expect(page.locator('meta[name=robots][content*=noindex]')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('1220 Wien · Donaustadt');
    await expect(page.getByRole('heading', { name: /Gefördert oder freifinanziert in 1220 Wien/ })).toBeVisible();
    await expect(page.getByText('2 von 3 Angeboten', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Beispiel anwenden' }).click();
    await expect(page.getByLabel('Miete bis')).toHaveValue('900');
    await expect(page.getByLabel('Eigenmittel bis')).toHaveValue('10000');
    await expect(page.locator('main [role=status]')).toHaveText('2 Treffer · 0 über dem Eigenmittellimit · 0 ohne genauen Betrag');
    await expect(page).toHaveURL(district + '?utm_source=Gruppe&budget=secret');
    await page.getByRole('button', { name: 'Zurücksetzen' }).click();
    await expect(page.getByRole('link', { name: /Pro ansehen/ })).toHaveAttribute('href', '/de?utm_source=gruppe#access');
    const schema = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText());
    expect(schema.breadcrumb.itemListElement.at(-1).item).toBe(site + district);
    expect(schema.mainEntity.numberOfItems).toBe(await page.locator('main ul li').count());
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('main a[href="' + path(0) + '"]')).toContainText(/Geprüft am 21\. Dez\. 2026.*\+ €\s1\.000,00 Ablöse/);
    await page.getByLabel('Eigenmittel bis').fill('0');
    await expect(page.locator('main [role=status]')).toHaveText('1 Treffer · 1 über dem Eigenmittellimit · 1 ohne genauen Betrag');
    await expect(page.locator('main a[href="' + path(0) + '"]')).toBeVisible();
    await expect(page.locator('main a[href="' + path(1) + '"]')).toHaveCount(0);
    await expect(page.locator('main a[href="' + path(2) + '"]')).toHaveCount(0);
    await page.getByLabel('Miete bis').fill('700');
    await expect(page.locator('main a[href="' + path(0) + '"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Zurücksetzen' }).click();
    await expect(page.locator('main a[href="' + path(1) + '"]')).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { value: async ({ url }: ShareData) => { document.title = url!; } });
    });
    await page.getByRole('button', { name: 'Seite teilen' }).click();
    await expect(page).toHaveTitle(site + district);
    await expect(page.locator('link[hreflang=en]')).toHaveAttribute('href', site + enDistrict);
    await expect(page.locator('link[hreflang=de-AT]')).toHaveAttribute('href', site + district);
    // The full navigation can paint the English form before React handles input.
    const ready = page.waitForResponse(r => r.url().endsWith('/api/account'));
    await page.getByRole('link', { name: 'English' }).click();
    await ready;
    await expect(page).toHaveURL(baseURL + enDistrict + '?utm_source=gruppe');
    await expect(page.locator('main')).toHaveAttribute('lang', 'en');
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', site + enDistrict);
    await expect(page.locator('link[hreflang=de-AT]')).toHaveAttribute('href', site + district);
    await expect(page.locator('link[hreflang=en]')).toHaveAttribute('href', site + enDistrict);
    await expect(page.locator('meta[name=robots][content*=noindex]')).toHaveCount(0);
    await expect(page.locator('main h1')).toContainText('Donaustadt');
    await expect(page.locator('main')).toContainText('Finanzierungsbeitrag');
    await expect(page.locator('main a[href="' + path(0) + '"]')).toContainText('€798.56');
    await expect(page.locator('main a[href="' + path(1) + '"]')).toContainText('Private transfer');
    await expect(page.locator('main a[href="' + path(1) + '"]')).toContainText('+ €25,000 Ablöse');
    await expect(page.locator('main a[href="' + path(2) + '"]')).not.toContainText(/deposit|Ablöse|Checked/);
    await expect(page.locator('main a[href="' + path(2) + '"]')).toContainText('Not stated');
    await expect(page.getByRole('link', { name: /See Pro/ })).toHaveAttribute('href', '/?utm_source=gruppe#access');
    const english = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText());
    expect(english.inLanguage).toBe('en');
    expect(english.mainEntity).toEqual(schema.mainEntity);
    expect(english.breadcrumb.itemListElement.at(-1).item).toBe(site + enDistrict);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByText(/2 Zimmer can mean one living room and one bedroom/)).toBeVisible();
    await page.getByLabel('Max contribution').fill('0');
    await expect(page.locator('main [role=status]')).toHaveText('1 match · 1 over the contribution limit · 1 without an exact amount');
    await page.getByLabel('Max monthly rent').fill('900');
    await expect(page.locator('main [role=status]')).toContainText('0 without an exact amount');
    await expect(page.locator('main a[href="' + path(0) + '"]')).toBeVisible();
    await expect(page.locator('main a[href="' + path(1) + '"]')).toHaveCount(0);
    await expect(page.locator('main a[href="' + path(2) + '"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(page.locator('main a[href="' + path(2) + '"]')).toBeVisible();
    await page.goto(enZero);
    await expect(page.locator('main ul').first().locator('a[href="' + path(0) + '"]')).toBeVisible();
    await expect(page.locator('main ul').first().locator('a[href="' + path(1) + '"]')).toHaveCount(0);
    await expect(page.locator('main a[href="' + path(2) + '"]')).toHaveCount(0);
    await expect(page.locator('main')).toContainText('Kaution');
    // Withdraw both URLs of the same flat to leave two distinct rentals.
    await listings.updateMany({ _id: { $in: [rows[0]._id, olderDuplicate] } }, { $set: { listing_status: 'taken' } });
    await page.goto(enDistrict);
    await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('main a[href="' + path(1) + '"]')).toBeVisible();
    await page.goto(enZero);
    await expect(page.locator('main')).toContainText('No listing currently states');
    await expect(page.getByRole('heading', { name: /Alternatives/ })).toBeVisible();
    await page.goto(zero);
    await expect(page.locator('main')).toContainText('Derzeit nennt kein Inserat ausdrücklich 0 €');
    expect(await (await request.get('/sitemap-rentals.xml')).text()).not.toContain(path(0));
    await listings.updateOne({ _id: rows[4]._id }, { $set: {
      own_funds: null, contribution_estimate_eur: { min: 0, max: 2500 },
    } });
    for (const [url, label] of [[district, 'ca. 0–2'], [enDistrict, 'Est. €0–€2,500']]) {
      await page.goto(url);
      await expect(page.locator('main a[href="' + path(1) + '"]')).toContainText(label);
      if (url === district) {
        await expect(page.getByText('0 von 2 Angeboten', { exact: true })).toBeVisible();
        await expect(page.getByText(/1 bis 900 € Miete .* 1 ohne genauen Beitrag/)).toBeVisible();
        await page.getByRole('button', { name: 'Nur nach Miete filtern' }).click();
        await expect(page.getByLabel('Miete bis')).toHaveValue('900');
        await expect(page.getByLabel('Eigenmittel bis')).toHaveValue('');
        await expect(page.locator('main [role=status]')).toHaveText('1 Treffer');
        await expect(page.locator('main a[href="' + path(1) + '"]')).toContainText(label);
      }
    }
    await page.goto(enZero);
    await expect(page.locator('main a[href="' + path(1) + '"]')).toHaveCount(0);
    await listings.updateOne({ _id: rows[4]._id }, { $set: { transfer_status: 'reserved', transfer_checked_at: new Date() } });
    expect(await (await request.get('/sitemap-rentals.xml')).text()).not.toContain(path(1));
    await listings.updateMany({ run }, { $set: { listing_status: 'taken' } });
    await page.goto(district);
    await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
    await page.goto(enDistrict);
    await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('link[hreflang]')).toHaveCount(0);
    const sparse = await (await request.get('/sitemap-rentals.xml')).text();
    expect(sparse).not.toContain(district);
    expect(sparse).not.toContain(enDistrict);
  } finally {
    await listings.deleteMany({ run });
    await client.close();
  }
});

test('browse German pages from the homepage without turning arbitrary searches into landing pages', async ({ page, request }) => {
  await page.goto('/de');
  await page.getByRole('link', { name: 'Genossenschaftswohnungen nach Bezirk' }).click();
  await expect(page).toHaveURL(new RegExp(directory + '$'));
  await expect(page.locator('main h1')).toHaveCount(1);
  await page.locator('main a[href="' + zero + '"]').click();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', site + zero);
  for (const slug of ['1240-wien', '1220-wien/billig']) {
    const invalid = await request.get(directory + '/' + slug, { headers: { 'User-Agent': 'Googlebot' } });
    expect(invalid.status()).toBe(404);
  }
});

test('English visitors can browse and change language without exposing their search', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Co-ops by district', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(en + '$'));
  for (const [english, german] of [[en, directory], [enZero, zero]]) {
    await page.goto(english + '?capital=500&rent=secret&utm_source=Uni');
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', site + english);
    await expect(page.locator('link[hreflang=de-AT]')).toHaveAttribute('href', site + german);
    await expect(page.locator('link[hreflang=x-default]')).toHaveAttribute('href', site + english);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { value: async ({ url }: ShareData) => { document.title = url!; } });
    });
    await page.getByRole('button', { name: 'Share page' }).click();
    await expect(page).toHaveTitle(site + english);
    await page.getByRole('link', { name: 'Deutsch' }).click();
    await expect(page).toHaveURL(new RegExp(german + '[?]utm_source=uni$'));
    await expect(page.locator('link[hreflang=en]')).toHaveAttribute('href', site + english);
  }
  for (const slug of ['1240', '1220/cheap', 'ohne-eigenmittel']) {
    const invalid = await request.get(en + '/' + slug, { headers: { 'User-Agent': 'Googlebot' } });
    expect(invalid.status()).toBe(404);
  }
});
