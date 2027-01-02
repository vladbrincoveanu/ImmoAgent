import { expect } from '@playwright/test';
import { test } from './mcp-fixture';
import { packageStages } from '../lib/purchase-package';

test('purchase caps, cash and paging use compulsory parking before fees', async ({ mcp, request, page }) => {
  const { db, run, invoke } = mcp;
  const homes = db.collection('listings');
  const ad = (price_total: number, description: string) => ({
    run, description, title: run + ' ' + price_total, url: 'https://fixture.invalid/' + run + '/' + price_total,
    bezirk: '1220', price_total, area_m2: 76, rooms: 3, processed_at: new Date(), image_url: '/vienna-small.webp',
  });
  try {
    const { insertedIds } = await homes.insertMany([
      ad(299000, 'Ein Garagenplatz (EUR 19.000) wird mitverkauft. Gesamtkaufpreis: 318.000,--'),
      ad(499900, 'Kaufpreis Garagenplatz (optional zu erwerben) EUR 32.000,--'),
      ad(310000, 'Befristet vermietet bis 2031.'),
      ad(240000, 'Zuzüglich verpflichtendem Stellplatz.'),
    ]);
    const listing_id = String(insertedIds[0]);
    const search = async (args: object) => (await invoke('search_listings', { districts: ['1220'], ...args })).structuredContent;
    expect((await search({ listing_id, max_price_eur: 300000 })).matched_listings).toBe(0);
    expect((await search({ financing: { ltv_pct: 80, max_cash_eur: 95000 } })).matched_listings).toBe(0);
    const filters = { sort: 'price_asc', max_price_eur: 500000, limit: 1, financing: { ltv_pct: 80 } };
    expect(await search(filters)).toMatchObject({ matched_listings: 2, next_offset: 1 });
    expect(await search({ ...filters, include_indefinitely_rented: true })).toMatchObject({ matched_listings: 3, next_offset: 1,
      listings: [{ asking_eur: 310000, possession: 'fixed_term_tenancy' }] });
    const data = await search(filters);
    expect(data.listings[0]).toMatchObject({ listing_id, asking_eur: 299000, package_eur: 318000,
      parking_eur: 19000, parking_treatment: 'required_extra', financing: { cash_needed_eur: 99784.36 } });
    expect((await search({ ...filters, offset: 1 })).listings[0]).toMatchObject({
      package_eur: 499900, parking_eur: 32000, parking_treatment: 'optional',
    });
    for (const feed of ['top', 'map']) {
      const result = await request.get('/api/listings/' + feed + '?district=1220&max_price=300000');
      expect((await result.json()).listings).toEqual([]);
    }
    await page.goto('/dashboard/listings/' + listing_id + '?ltv=80');
    await expect(page.getByTestId('financing-estimate')).toContainText('Cash needed€99,784');
    await expect(page.getByRole('region', { name: 'Before you make an offer' })).toContainText('€318,000');
    await page.getByRole('link', { name: 'Check costs and documents' }).click();
    await expect(page.getByLabel('Purchase check')).toContainText('€99,784');
    await page.getByRole('button', { name: 'Watch this listing' }).click();
    const watched = page.getByRole('region', { name: 'Watched apartments' });
    await expect(watched).toContainText('€318,000');
    await homes.updateOne({ _id: insertedIds[0] }, { $set: { price_total: 290000, description: 'Unbefristet vermietet.', available_from: 'Verfügbar ab: 01.05.2028' } });
    await page.reload();
    await expect(watched).toContainText('€290,000 · Open-ended tenancy · Advertised handover 01.05.2028');
    for (const date of ['11/2027', '05/2028', 'November 2027', 'Mai 2028']) {
      await homes.updateOne({ _id: insertedIds[0] }, { $set: { description: 'Vermietet bis ' + date } });
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(watched).toContainText('Fixed-term tenancy · Advertised lease end ' + date);
    }
    await watched.getByRole('button', { name: 'Remove' }).click();
    await expect(watched).not.toContainText('€318,000');
  } finally { await homes.deleteMany({ run }); }
});

test('free MCP scopes, tenancy exclusions and ID history agree with Pro', async ({ request, mcp }) => {
  const path = '/api/mcp/buyer';
  const headers = { Accept: 'application/json, text/event-stream',
    'x-vercel-forwarded-for': '2001:db8:1::' + mcp.run.slice(0, 4) + ':' + mcp.run.slice(4, 8) };
  const rpc = async (name: string, args = {}) => {
    const response = await request.post(path, { headers, data: { jsonrpc: '2.0', id: 1,
      method: 'tools/call', params: { name, arguments: args } } });
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    const text = await response.text();
    return JSON.parse(text.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? text).result;
  };
  const input = { advert: { source: 'Ad', evidence_location: 'Description', observed_on: '2026-12-19', headline_eur: 299000,
    extras: [{ label: 'Garage', treatment: 'required_extra', price_eur: 19000 }] }, property_cap_eur: 300000 };
  const first = await rpc('screen_purchase', input);
  expect(first.structuredContent).toMatchObject({ package_eur: 318000, over_cap_by_eur: 18000, charge_eur: 0 });
  expect(await rpc('screen_purchase', input)).toEqual(first);
  expect((await rpc('screen_purchase', { ...input, property_cap_eur: -1 })).isError).toBe(true);
  const { db, run, invoke } = mcp;
  const homes = db.collection('listings');
  const district = '1210', districts = [district];
  const ad = { run, bezirk: district, price_total: 290000, area_m2: 75, rooms: 3, processed_at: new Date(), image_url: '/vienna-small.webp' };
  try {
    const { insertedIds } = await homes.insertMany([
      { title: 'Unbefristet vermietet' }, { purchase_description: 'Unbefristeter Mietvertrag' },
      { special_features: ['Baurechtswohnung'], description: 'Bis Mai 2028 befristet vermietete Wohnung ' + run }, { availability_status: 'rented_unbefristet' },
      { description: 'Kein Baurecht', price_history: [{ price_total: 320000, recorded_at: new Date() }] },
      { source_enum: 'derstandard' },
    ].map((details, i) => ({ ...ad, title: run + i, url: 'https://fixture.invalid/' + run + i, ...details })));
    const args = { districts, limit: 1 };
    const result = await rpc('search_listings', args);
    expect(result.structuredContent).toMatchObject({ matched_listings: 1, next_offset: null, listings: [{ possession: 'unknown' }] });
    const { trial, ...listings } = result.structuredContent;
    expect(trial.remaining).toBe(19);
    expect(listings).toEqual((await invoke('search_listings', args)).structuredContent);
    expect(JSON.stringify(result)).not.toContain(run);
    const include = { include_indefinitely_rented: true, include_leasehold: true };
    const all = (await rpc('search_listings', { ...include, districts })).structuredContent;
    expect(all.matched_listings).toBe(5);
    expect(all.listings).toContainEqual(expect.objectContaining({ possession: 'open_ended_tenancy', possession_source: 'purchase_description' }));
    expect(all.listings).toContainEqual(expect.objectContaining({ leasehold_disclosed: true, advertised_lease_end: 'Mai 2028' }));
    expect(JSON.stringify(all)).not.toContain(run);
    const history = await rpc('search_listings', { listing_id: String(insertedIds[4]) });
    expect(history.structuredContent.listings[0].asking_history).toMatchObject([{ asking_eur: 320000 }, { asking_eur: 290000 }]);
    for (const [options, n] of [[{}, 1], [include, 5]] as const) {
      expect((await invoke('compare_districts', { districts, ...options })).structuredContent.listings).toBe(n);
      expect((await invoke('price_cuts', { districts, ...options })).structuredContent.matched_listings).toBe(n);
      expect((await invoke('benchmark_apartment', { district, area_m2: 75, asking_price_eur: 290000, ...options }))
        .structuredContent.comparable_eur_per_m2.n).toBe(n);
    }
  } finally { await homes.deleteMany({ run }); }
});

test('compare page references locally and register one interest without sending the evidence', async ({ page, mcp }) => {
  const email = mcp.run + '@example.org';
  const leads = mcp.db.collection('buyer_review_interest');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/buyer-check');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.getByLabel('Asking price (€)').fill('299000');
  await page.getByLabel('Your limit (€)').fill('300000');
  await page.getByLabel('Parking or other extras').selectOption('required_extra');
  await page.getByLabel('Extras (€)').fill('19000');
  await expect(page.getByText('€18,000 over your limit')).toBeVisible();
  await page.getByLabel('Parking or other extras').selectOption('optional');
  await expect(page.getByText('Within your stated limit before fees')).toBeVisible();
  for (const i of [0, 1]) {
    await page.getByLabel('Document and page').nth(i).fill('Private draft p. ' + (i + 1));
    await page.getByLabel('Flat code').nth(i).fill('A');
    await page.getByLabel('Month', { exact: true }).nth(i).fill('2026-10');
    await page.getByLabel('Amount (€)').nth(i).fill(i ? '232.74' : '230');
    await page.getByLabel('What it covers').nth(i).selectOption('full_unit_total_gross');
  }
  const compare = page.getByRole('button', { name: 'Compare figures' });
  await compare.click();
  await expect(page.getByText(/Check that both figures/)).toBeVisible();
  await page.getByLabel('I checked').check();
  await compare.click();
  await expect(page.getByText('Monthly difference €2.74')).toBeVisible();
  try {
    const path = '/api/buyer-check/interest';
    expect((await page.request.post(path, { data: { email } })).status()).toBe(400);
    await page.getByLabel('Email for the pilot').fill(email);
    for (const checkbox of await page.locator('#pilot input[type=checkbox]').all()) await checkbox.check();
    const response = page.waitForResponse(r => r.url().endsWith(path));
    await page.getByRole('button', { name: 'Register interest' }).click();
    const data = (await response).request().postDataJSON();
    await expect(page.getByText('Interest registered.', { exact: false })).toBeVisible();
    expect((await page.request.post(path, { data: { ...data, email: email.toUpperCase() } })).ok()).toBeTruthy();
    expect((await page.request.post(path, { data: { ...data, documents: false } })).status()).toBe(400);
    const rows = await leads.find({ email }).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ proposed_eur: 99, contact: true });
    expect(JSON.stringify(rows)).not.toMatch(/Private draft|299000|stripe|mail":\{|23274/);
    expect(await mcp.db.collection('upgrade_requests').countDocuments({ email })).toBe(0);
    expect((await page.request.get('/api/admin/demand')).status()).toBe(401);
    if (process.env.ADMIN_PASSWORD) {
      const report = await page.request.get('/api/admin/demand', { headers: { Authorization: 'Bearer ' + process.env.ADMIN_PASSWORD } });
      expect((await report.json()).buyers).toContainEqual(expect.objectContaining({ email, proposed_eur: 99 }));
    }
  } finally { await leads.deleteMany({ email }); }
});

test('package evidence keeps optional repeats and abstains on inconsistent prices', async ({ mcp }) => {
  const ads = [
    'Kaufpreis Garagenplatz (optional zu erwerben) : EUR 32.000,--. Optional kann ein PKW-Stellplatz für EUR 32.000 erworben werden.',
    'Garage im Kaufpreis enthalten.',
    'Zzgl. Garagenplatz EUR 19.000.',
    'Garagenplatz zzgl. EUR 19.000',
    'Garage EUR 19.000. Gesamtkaufpreis 325.000.',
    'Stellplatz EUR 19.000. Stellplatz EUR 19.000.',
    'Garage nicht verpflichtend.',
    'Garagenplatz EUR 32.000 (optional) zzgl. USt.',
    'Zuzüglich verpflichtendem Abstellplatz EUR 19.000',
    'Zzgl. EUR 19.000 für den Abstellplatz',
    'Garagenplatz optional, EUR 19.000. Gesamtkaufpreis 318.000.',
    'Kaufpreis Garagenplatz auf Anfrage. Der Stellplatz muss mitgekauft werden.',
  ];
  const rows = await mcp.db.aggregate([
    { $documents: ads.map(description => ({ price_total: 299000, description })) },
    ...packageStages(),
  ]).toArray();
  expect(rows.map(row => row.package_eur)).toEqual([299000, 299000, 318000, 318000, null, null, 299000, 299000, 318000, null, null, null]);
  expect(rows[0].parking_treatment).toBe('optional');
  expect(rows[1].parking_treatment).toBe('included');
});

test('parking a buyer may skip leaves the price clear, and parking a buyer must take is added', async ({ mcp }) => {
  const cases: [string, number | null, string | null][] = [
    ['Zusätzlich besteht die Möglichkeit, einen Garagenstellplatz um EUR 48.000 zu erwerben.', 299000, 'optional'],
    ['Beim Kauf kann ein Kfz-Stellplatz in der hauseigenen Tiefgarage um € 44.000,- erworben werden.', 299000, 'optional'],
    ['Ein Stellplatz kann in der hauseigenen Tiefgarage für 25.000EUR erworben werden.', 299000, 'optional'],
    ['Für ausgewählte Wohnungen steht ein Tiefgaragenstellplatz zum Kaufpreis von € 25.000,– zur Verfügung.', 299000, 'optional'],
    ['Tiefgarage mit 19 Stellplätzen (Kaufpreis je Stellplatz: EUR 30.000).', 299000, 'optional'],
    ['optional Stellplatz: € 27.600,00 zzgl. 20% USt. optional Stellplatz: € 30.000,00', 299000, 'optional'],
    ['zzgl. PKW Stellplatz: 41.800EUR\nHWB: 26,90\nzzgl. PKW Stellplatz: 41.800EUR', 340800, 'required_extra'],
    ['Garagenplatz muss für 20.000€ dazu gekauft werden', 319000, 'required_extra'],
    ['Im Innenhof befindet sich ein Stellplatz welcher für EUR 25.000 erworben werden muss.', 324000, 'required_extra'],
    ['Ein Garagenstellplatz ist verpflichtend anzukaufen. Kaufpreis EUR 25.900,- (nicht im Wohnungskaufpreis enthalten).', 324900, 'required_extra'],
    ['Der Kauf eines Garagenstellplatzes (Nr. 4) ist verpflichtend. Der Kaufpreis von EUR 25.900,00 ist nicht enthalten.', 324900, 'required_extra'],
    ['Garage Nr 25 (VERPFLICHTEND)EUR 25.900,00', 324900, 'required_extra'],
    ['Die Wohnung kann nur gemeinsam mit dem Stellplatz erworben werden. Stellplatz: € 25.000.', 324000, 'required_extra'],
    ['Die Wohnung kann ausschließlich gemeinsam mit dem Stellplatz erworben werden. Stellplatz: € 25.000.', 324000, 'required_extra'],
    ['Zzgl. Stellplatz Nr. 12: EUR 25.000. Zzgl. Stellplatz Nr. 13: EUR 25.000.', null, 'unclear'],
    ['Zzgl. Stellplatz Nr. 12: EUR 25.000. HWB: 26,90. Zzgl. Stellplatz Nr. 12: EUR 25.000.', 324000, 'required_extra'],
    ['Zzgl. Stellplatz EUR 25.000,00 netto.', null, 'unclear'],
    ['Zzgl. Stellplatz (Nr. 1): EUR 25.000. Zzgl. Stellplatz Nr. 2: EUR 25.000.', null, 'unclear'],
    ['Die Wohnung kann ausschließlich gemeinsam mit dem Stellplatz erworben werden. Paketpreis: € 299.000. Davon entfallen auf den Stellplatz € 25.000.', null, 'unclear'],
    ['Zzgl. Stellplatz Nr. 1: EUR 25.000. Zzgl. Stellplatz Nr. 2: EUR 25.000.', null, 'unclear'],
    ['Garage Nr 25 (VERPFLICHTEND) EUR 25.900 netto zzgl. 20 % USt.', null, 'unclear'],
    ['Ein Garagenplatz ist verpflichtend um EUR 80.000 mitzuerwerben. Optional kann ein zweiter Garagenplatz erworben werden.', null, 'unclear'],
    ['Zzgl. Stellplatz EUR 19.000. Zzgl. Stellplatz EUR 25.000.', null, 'unclear'],
    ['Ein Stellplatz in der Tiefgarage ist verpflichtend anzukaufen (Kaufpreis ab € 15.000).', null, 'unclear'],
    ['Zur Wohnung gehört auch ein Garagenstellplatz, der EUR 11.000,- kostet.', 310000, 'required_extra'],
    ['Die Wohnung wird mit einem Garagenstellplatz verkauft (Kaufpreis EUR 26.000,-).', 325000, 'required_extra'],
    ['Die Garagenbox wird gemeinsam mit der Wohnung veräußert. Der Kaufpreis für die Garagenbox beträgt € 25.000,-- und ist im Wohnungskaufpreis nicht enthalten.', 324000, 'required_extra'],
    ['KFZ-Stellplatz (Stapelparker in der Tiefgarage): € 15.000 zuzüglich zum Kaufpreis der Wohnung', 314000, 'required_extra'],
    ['Der Kaufpreis für den zugehörigen KFZ-Stapelparkplatz beträgt € 15.000 und ist für kleine Autos geeignet.', 314000, 'required_extra'],
    ['Grundsätzlich ist zu jeder Wohnung ein Stellplatz zu erwerben. (€ 32.500,- Fixparkplatz, € 14.500,- Stapelparkplatz)', null, 'unclear'],
    ['AUF WUNSCH GARAGENBOX EUR 25.000.-', 299000, 'optional'],
    ['Die Wohnung wird mit einem Garagenstellplatz verkauft (Kaufpreis EUR 26.000 netto zzgl. 20 % USt.).', null, 'unclear'],
    // VAT on another price does not make the parking space compulsory.
    ['Anlegerpreis: EUR 270.000 zzgl. 20 % USt\nTiefgaragenstellplatz: EUR 50.000', null, 'unclear'],
    ['Betriebskosten: € 115,40 zzgl. 10 % USt. Lift: € 9,75 zzgl. 10% Betriebskosten Tiefgaragenstellplatz: € 10,07', 299000, null],
    ['Zuzügliches Zubehör:\nTiefgaragenstellplatz: EUR 29.000,00 (zzgl. 20% USt) für ANLEGER, EUR 31.000,00 für EIGENNUTZER', 330000, 'required_extra'],
    ['Ruhige Wohnanlage - Garagenplatz um 25.000€ erhältlich - Vollunterkellert', 299000, 'optional'],
    ['Zusätzlich kann ein praktischer Tiefgaragenstellplatz um 15.000 EUR angekauft werden.', 299000, 'optional'],
    ['Ein KFZ-Stellplatz im Innenhof steht zusätzlich zum Erwerb zur Verfügung. Kaufpreis des KFZ-Stellplatzes: EUR 20.000, zusätzlich zum Kaufpreis der Wohnung.', 299000, 'optional'],
    ['Tiefgaragenstellplätze im Eigentum sind nach der Errichtung der Tiefgarage um EUR 50.000 pro Stellplatz erhältlich', 299000, 'optional'],
    ['Der Wohnung ist ein Tiefgaragenstellplatz zugeordnet, welcher gemeinsam mit der Wohnung zu erwerben ist. Der Kaufpreis für den Stellplatz beträgt EUR 38.000,- und ist nicht im Kaufpreis der Wohnung enthalten.', 337000, 'required_extra'],
    ['Der Garagenplatz muss miterworben werden. Der Kaufpreis für den Garagenstellplatz beläuft sich auf 29.000,-- Euro. Somit Gesamtkaufpreis: 328.000,-- Euro', 328000, 'required_extra'],
    ['KAUFPREIS EUR 299.000,– Wohnung zzgl. EUR 30.000,– Garagenstellplatz Der Erwerb des Garagenstellplatzes ist obligatorisch. Gesamtkaufpreis: EUR 329.000,–', 329000, 'required_extra'],
    ['Tiefgaragenplatz (als Wohnungszubehör) EUR 29.000 zzgl. zum Angebotspreis', 328000, 'required_extra'],
    ['2 Tiefgaragenstellplätze (je EUR 50.000, verpflichtend)', null, 'unclear'],
    ['Auf Wunsch zzgl. EUR 30.000 Garagenstellplatz', 299000, 'optional'],
    ['Auf Wunsch: zzgl. EUR 30.000 Garagenstellplatz', 299000, 'optional'],
    ['Optional zzgl. EUR 30.000 Garagenstellplatz', 299000, 'optional'],
    ['Nicht optional: zzgl. EUR 30.000 Garagenstellplatz', 329000, 'required_extra'],
    ['Zuzügliches Zubehör: Tiefgaragenstellplatz: EUR 29.000 (zzgl. 20% USt) für ANLEGER, EUR 31.000 für EIGENNUTZER. Zweiter Stellplatz: EUR 19.000', null, 'unclear'],
    ['Zuzügliches Zubehör: Tiefgaragenstellplatz: EUR 29.000 (zzgl. 20% USt) für Anleger, EUR 31.000 für Eigennutzer. Zweiter Stellplatz: EUR 29.000', null, 'unclear'],
    ['zzgl. 2 Garagenplätze mit je EUR 35.000,-\nEs ist verpflichtend die 2 Garagenplätze dazu zu kaufen.', null, 'unclear'],
    ['Kaufpreis Wohnung: €\u00a0299.000,– Garage:\u00a0€\u00a045.000,-- zusätzlich', null, 'unclear'],
  ];
  const rows = await mcp.db.aggregate([
    { $documents: cases.map(([description]) => ({ price_total: 299000, description })) },
    ...packageStages(),
  ]).toArray();
  expect(rows.map((row, i) => [cases[i][0], row.package_eur, row.parking_treatment])).toEqual(cases);
});
