import { test, expect } from '@playwright/test';
import { MongoClient, ObjectId } from 'mongodb';
import { seedListings, purchases } from './listings-fixture';
import { queueDigests } from '../lib/sale-digest';

seedListings(() => {
  const [a, b, c, d, e, f] = purchases();
  const base = { ...a, title: 'Investor and owner price', address: 'Gudrunstraße 120, 1100 Wien',
    bezirk: '1100', area_m2: 45.31, price_total: 254200, unit_number: '57', property_id: 'buyer-test-57',
    purchase_description: 'Der Kaufpreis beläuft sich auf 274.800 EUR für den Endnutzer. Anlegerpreis 254.200 EUR netto.zzgl. USt.\nProvisionsfrei.',
    monthly_charges_eur: 215 };
  return [base, { ...base, url: b.url, title: 'Same flat', source_enum: 'findmyhome', price_total: 274800,
    price_history: [{ date: Date.now() / 1000 - 74 * 86400, price_total: 298000 }] },
    { ...base, title: 'Neighbour', unit_number: '58', property_id: 'buyer-test-58', url: c.url,
      price_total: 310000, purchase_description: 'Bezugsfrei. Monatliche Kosten (exkl. MWSt): 195 EUR. Provision 3% zzgl. USt.' },
    { ...d, title: 'Let flat', purchase_description: 'Vermietet bis 31.12.2031' },
    { ...e, title: 'Ground lease', purchase_description: 'Die Wohnung steht auf Baurechtsgrund.' },
    { ...f, title: 'Nettopreis für Anleger' },
    { ...purchases()[1], title: 'Floridsdorf', address: 'Bertlgasse 3/11, 1210 Wien', bezirk: '1210',
      first_scraped_at: Date.now() / 1000 - 86400, price_history: [], purchase_description: 'Fertigstellung Q4/2028.' }];
});

test('one owner price per unit, one card per building, oldest history and routed minutes', async ({ request }) => {
  const listings = async (q: string) => (await (await request.get('/api/listings/top?' + q)).json()).listings;
  const page = await listings('max_price=400000&sort=date_desc&max_ubahn_walk=10');
  expect(page).toHaveLength(2);
  expect(page[0]).toMatchObject({ title: 'Floridsdorf', ubahn_walk_minutes: 10, completion: 'Q4 2028' });
  expect(page[1]).toMatchObject({ unit_count: 2, lowest_owner_price: 274800 });
  const [only] = await listings('max_price=300000&district=1100&profile=owner_occupier');
  expect(only).toMatchObject({ price_total: 274800, commission_free: true, unit_count: 1 });
  expect(only.first_scraped_at).toBeLessThan(Date.now() / 1000 - 70 * 86400);
  expect(await listings('max_price=270000&district=1100')).toEqual([]);
  const detail = await (await request.get('/api/listings/' + only._id)).json();
  expect(detail).toMatchObject({ price_total: 274800, score: only.score, monthly_charges_eur: 215 });
  expect(detail).not.toHaveProperty('purchase_description');
  const letHome = await listings('district=1020&include_indefinitely_rented=true');
  expect(letHome).toMatchObject([{ title: 'Let flat', advertised_lease_end: '31.12.2031', ranking: { value: { points: null } } }]);
});

test('checks a mandatory parking total against the owner price', async ({ request }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const listings = client.db('immo').collection('listings');
  const ad = { ...purchases()[0], purchase_description: 'Anlegerpreis: € 254.200 | Eigennutzerpreis: € 274.800. Verpflichtend Stellplatz € 12.000. Gesamtkaufpreis: € 286.800.',
    price_total: 254200 };
  const { insertedId } = await listings.insertOne(ad);
  try {
    const detail = await (await request.get('/api/listings/' + insertedId)).json();
    expect(detail).toMatchObject({ price_total: 274800, parking_treatment: 'required_extra', package_eur: 286800, estimated_equity_eur: 57360 });
  } finally { await listings.deleteOne({ _id: insertedId }); await client.close(); }
});

test('a dashed project range never meets a budget, but a single owner price does', async ({ request }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const listings = client.db('immo').collection('listings');
  const { insertedId } = await listings.insertOne({ ...purchases()[0], title: 'Vorsorgewohnung', address: 'Rangegasse 7',
    url: 'https://example.com/range', bezirk: '1230', price_total: 254200 });
  const found = async (query: string) => (await (await request.get('/api/listings/top?refresh=1&district=1230' + query)).json())
    .listings.map((row: { price_total: number }) => row.price_total);
  try {
    for (const [purchase_description, all, at275] of [
      ['Eigennutzerpreis: € 274.800 – € 350.000', [], []],
      ['€ 274.800 – € 350.000 für Eigennutzer', [], []],
      ['Anlegerpreis: € 254.200,– | Eigennutzerpreis: € 274.800,–', [274800], [274800]],
    ] as [string, number[], number[]][]) {
      await listings.updateOne({ _id: insertedId }, { $set: { purchase_description } });
      expect(await found('')).toEqual(all);
      expect(await found('&max_price=275000')).toEqual(at275);
      expect(await found('&max_price=270000')).toEqual([]);
      expect(await listings.findOne({ _id: insertedId })).toMatchObject({ price_total: 254200 });
    }
  } finally { await listings.deleteOne({ _id: insertedId }); await client.close(); }
});

test('a budget search finds homes for owners that also mention investors, VAT on a fee or let neighbours', async ({ request }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const listings = client.db('immo').collection('listings');
  const { insertedId } = await listings.insertOne({ ...purchases()[0], title: 'Helle Wohnung', address: 'Invitationgasse 7',
    url: 'https://example.com/invitation', bezirk: '1230', price_total: 274800 });
  const found = async (query: string) => (await (await request.get('/api/listings/top?refresh=1&district=1230' + query)).json())
    .listings.map((row: { price_total: number }) => row.price_total);
  try {
    for (const [purchase_description, prices] of [
      ['Honorar: 1,8 % vom Kaufpreis zzgl. 20 % USt.', [274800]],
      ['Es entstehen 33 Eigentums- und Vorsorgewohnungen.', [274800]],
      ['Der Kaufpreis beträgt für Anleger EUR 254.200 Netto zzgl. 20% USt.', [274800]],
      ['Der angeführte Kaufpreis versteht sich zuzüglich 20 % Umsatzsteuer.', []],
      ['Freie Wohnungen sowie ausgewählte vermietete Bestandsobjekte', [274800]],
      ['27 Wohnungen derzeit sofort bezugsfrei, während eine Einheit unbefristet vermietet ist.', [274800]],
      ['Leerstehende Wohnungen sowie unbefristet vermietete Anlagewohnungen. Die Einheit ist leerstehend.', [274800]],
      ['Freie Wohnungen sowie ausgewählte vermietete Bestandsobjekte. Die Wohnung ist unbefristet vermietet.', []],
    ] as [string, number[]][]) {
      await listings.updateOne({ _id: insertedId }, { $set: { purchase_description } });
      expect(await found('&max_price=275000'), purchase_description).toEqual(prices);
      expect(await found('&max_price=270000')).toEqual([]);
    }
  } finally { await listings.deleteOne({ _id: insertedId }); await client.close(); }
});

test('guest hearts, notes, hiding, and a shared list without private notes', async ({ page, browser, baseURL }) => {
  await page.goto('/dashboard?type=apartment&district=1100');
  await page.getByRole('button', { name: 'Add to favourites' }).click();
  await page.getByRole('link', { name: 'Favourites (1)' }).click();
  await page.getByLabel('Private note').fill('Private visit');
  const id = (await page.getByRole('article').getByRole('heading').getByRole('link').getAttribute('href'))!.split('/').pop();
  const second = await browser.newPage({ baseURL });
  await second.goto('/dashboard/shortlist#' + id);
  await expect(second.getByRole('heading', { name: 'Shared favourites' })).toBeVisible();
  await expect(second.getByRole('article').getByRole('heading').getByRole('link')).toBeVisible();
  await expect(second.getByLabel('Private note')).toHaveCount(0);
  await second.close();
  await page.goBack();
  await page.getByRole('button', { name: 'Not for me' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click(); // The note would go too.
  await page.reload();
  await expect(page.getByText('Show 1 hidden again')).toBeVisible();
  await expect(page.locator('.listing-card')).toHaveCount(0);
});

test('guest daily sale mail requires confirmation and never repeats the same home', async ({ page, request, baseURL }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('immo');
  const saved = db.collection('saved_searches');
  const api = '/api/sale-alert';
  const email = 'buyer@example.invalid';
  const res = await page.request.post('/api/saved-searches', { data: { name: 'Buy', params: { district: '1100', type: 'apartment' } } });
  const id = (await res.json())._id;
  const filter = { _id: new ObjectId(id) };
  const alert = async () => (await saved.findOne(filter))?.sale;
  // Nothing is queued before 07:00 in Vienna, so do not depend on when the test runs.
  const noon = new Date();
  noon.setUTCHours(12, 0, 0, 0);
  try {
    expect((await request.post(api, { data: { id, action: 'start', email } })).status()).toBe(403);
    await page.goto('/dashboard?district=1100&type=apartment');
    await page.getByTestId('saved-searches-toggle').click();
    const form = page.getByRole('form', { name: 'Sale alert for Buy' });
    await form.getByLabel('Email for Buy').fill(email);
    await form.getByRole('button', { name: 'Get daily email' }).click();
    await expect(page.getByText('Awaiting confirmation')).toBeVisible();
    const token = (await alert()).mail.text.match(/#confirm\/([\w-]+)/)[1];
    await page.goto(baseURL + '/sale-alert#confirm/' + token);
    expect((await alert()).start).toBeFalsy();
    await page.getByRole('button', { name: 'Confirm alert' }).click();
    await expect(page.getByRole('status')).toContainText('active');
    await page.goto('/dashboard?district=1100&type=apartment');
    await page.getByTestId('saved-searches-toggle').click();
    await expect(page.getByText('Daily email on')).toBeVisible();
    expect(await queueDigests(db, noon)).toBe(0);
    await saved.updateOne(filter, { $set: { 'sale.start': new Date(Date.now() - 90 * 86400000) } });
    expect(await queueDigests(db, noon)).toBe(1);
    const mail = (await alert()).mail;
    expect(mail.to).toBe(email);
    expect(mail.text).toContain('2 homes from €274,800');
    expect(new Set(mail.text.match(/dashboard\/listings\/[a-f0-9]+/g)).size).toBe(2);
    expect(await queueDigests(db, noon)).toBe(0);
    await saved.updateOne(filter, { $unset: { 'sale.mail': '' } });
    expect(await queueDigests(db, new Date(+noon + 86400000))).toBe(0);
    const stop = mail.text.match(/#unsubscribe\/([\w-]+)/)[1];
    expect((await request.post(api, { data: { action: 'unsubscribe', token: stop } })).ok()).toBe(true);
    expect(await alert()).toBeUndefined();
  } finally { await saved.deleteOne(filter); await client.close(); }
});

test('withdrawal records the confirmed declaration and receipt without signing in', async ({ page }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const rows = client.db('immo').collection('withdrawals');
  const contract = 'test-' + new ObjectId();
  try {
    await page.goto('/withdraw');
    await page.getByLabel('Vor- und Nachname').fill('Test Person');
    await page.getByLabel('Vertrag (').fill(contract);
    await page.getByLabel('E-Mail für die Bestätigung').fill('buyer@example.invalid');
    await page.getByRole('button', { name: 'Weiter zur Prüfung' }).click();
    expect(await rows.countDocuments({ contract })).toBe(0);
    await page.getByRole('button', { name: 'Widerruf bestätigen' }).click();
    await expect(page.getByRole('status')).toContainText('eingegangen');
    const doc = await rows.findOne({ contract });
    expect(doc?.receipt.text).toContain(contract);
    expect(doc?.receipt.text).toContain('Test Person');
    expect(doc?.receipt.to).toBe('buyer@example.invalid');
    expect(doc?.received_at).toBeInstanceOf(Date);
  } finally { await rows.deleteMany({ contract }); await client.close(); }
});
