import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { expect, test } from '@playwright/test';

const home = {
  _id: '000000000000000000000001', title: 'Vienna flat', image_url: '/vienna-small.webp',
  source_enum: 'willhaben', url: 'https://fixture.invalid/home', bezirk: '1010', price_total: 290000,
  area_m2: 65, rooms: 2, score: 79, coordinate_source: 'exact',
  coordinates: { lat: 48.21225, lon: 16.363872 }, address: 'Schottengasse 1',
};
const street = {
  ...home, _id: '000000000000000000000002', title: 'Street flat', coordinate_source: 'street',
  address: 'Schottengasse', coordinates: { lat: 48.213, lon: 16.363 },
};

test('map distinguishes approximate pins and can show verified entrances alone', async ({ page }) => {
  const edge = {
    ...home, _id: '000000000000000000000003', title: 'Outer district flat', bezirk: '1220',
    address: '1220 Wien', coordinates: { lat: 48.225, lon: 16.55 }, coordinate_source: 'publisher',
  };
  await page.route('**/api/listings/map**', route => route.fulfill({ json: { listings: [home, street, edge] } }));
  await page.goto('/dashboard/map?sort=score_desc');
  const markers = page.locator('.price-marker');
  await expect(markers).toHaveCount(3);
  // The border pin is outside the initial viewport, so it has no sidebar card yet.
  await expect(page.locator('.price-marker[aria-label="Approximate pin · Outer district flat"]')).toHaveCount(1);
  await expect(markers.filter({ hasText: 'Street' })).toHaveCount(1);
  await expect(page.getByTestId('slim-listing-card').filter({ hasText: 'Street only' })).toHaveCount(1);
  await page.locator('.entrance-marker').click();
  const selected = page.getByTestId('selected-card');
  await expect(selected).toContainText(home.title);
  await page.getByTestId('layers-btn').click();
  const onlyVerified = page.getByLabel('Verified entrances only');
  await onlyVerified.check();
  await expect(markers).toHaveCount(1);
  await expect(page.getByTestId('slim-listing-card')).toContainText('Verified entrance');
  await expect(selected).toContainText(home.title);
  await onlyVerified.uncheck();
  await expect(markers).toHaveCount(3);
  await expect(selected).toContainText(home.title);
});

test('live updates keep a clicked home selected through a failed refresh and retry', async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const requests: (string | null)[] = [];
  let release!: () => void;
  const refreshing = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/listings/map**', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has('bounds') && !query.has('refresh')) return route.fulfill({ json: { listings: [home] } });
    const focus = query.get('focus');
    requests.push(focus);
    if (requests.length === 1) return route.fulfill({ json: { listings: [home] } });
    if (requests.length === 2) {
      await refreshing;
      return route.fulfill({ status: 503 });
    }
    // The clicked home would now fall outside the map's result limit.
    await route.fulfill({ json: { listings: focus === home._id ? [home, street] : [street] } });
  });
  const stream = page.waitForResponse(req => req.url().endsWith('/api/listings/stream'));
  await page.route('**/api/listings/stream', route => route.fulfill({
    contentType: 'text/event-stream',
    body: Array.from({ length: 8 }, (_, id) =>
      'data: ' + JSON.stringify({ type: 'new_listing', data: { _id: String(id) } }) + '\n\n'
    ).join('') + 'data: {"type":"unsupported"}\n\n',
  }));
  await page.goto('/dashboard/map?sort=score_desc');
  await stream;
  await page.locator('.entrance-marker').click();
  const selected = page.getByTestId('selected-card');
  await expect(selected).toContainText(home.title);
  expect(requests).toEqual([null]);
  await page.clock.runFor(600);
  // A viewport refresh can still be in progress on the first timer tick.
  await expect.poll(async () => {
    if (requests.length < 2) await page.clock.fastForward(15_000);
    return [...requests];
  }).toEqual([null, home._id]);
  await expect(selected).toContainText(home.title);
  const failed = page.waitForResponse(res => res.status() === 503 && res.url().includes('/api/listings/map'));
  release();
  await failed;
  await expect.poll(async () => {
    if (requests.length < 3) await page.clock.fastForward(15_000);
    return [...requests];
  }).toEqual([null, home._id, home._id]);
  await expect(page.locator('.price-marker')).toHaveCount(2);
  await expect(selected).toContainText(home.title);
  await page.clock.fastForward(15_000);
  expect(requests).toEqual([null, home._id, home._id]);
});

test('street-only ads cannot produce directions or a door-to-door commute', async ({ page }) => {
  await page.route('**/api/listings/top**', route => route.fulfill({ json: { listings: [street], total: 1, nextOffset: null } }));
  await page.route('**/api/listings/' + street._id + '**', route => route.fulfill({ json: street }));
  const requests: string[] = [];
  page.on('request', req => { if (req.url().includes('/api/commute?')) requests.push(req.url()); });
  await page.goto('/dashboard?dest_lat=48.2&dest_lon=16.37&dest_name=Stephansplatz');
  await expect(page.getByText('Walk time unknown · No verified entrance')).toBeVisible();
  await page.getByText('Street flat').first().click();
  await expect(page.getByTestId('address-detail')).toContainText('Street only');
  await expect(page.getByTestId('directions-link')).toHaveCount(0);
  await expect(page.getByTestId('commute-panel')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('coincident listings use one marker and stay individually reachable', async ({ page }) => {
  const other = { ...home, _id: street._id, title: 'Second flat' };
  await page.route('**/api/listings/map**', route => route.fulfill({ json: { listings: [home, other] } }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/dashboard/map?sort=score_desc');
  const pin = page.locator('.price-marker');
  await expect(pin).toHaveCount(1);
  await expect(pin).toContainText('2 listings');
  await pin.click();
  await expect(page.getByTestId('selected-card')).toContainText(home.title);
  await pin.click();
  await expect(page.getByTestId('selected-card')).toContainText(other.title);
});

for (const view of ['list', 'map']) {
  test(view + ' can include unknown walks without admitting verified homes over the limit', async ({ page }) => {
    const isMap = view === 'map';
    const far = { ...home, title: 'Too far', coordinates: { lat: 48.21, lon: 16.42 } };
    await page.route('**/api/listings/' + (isMap ? 'map' : 'top') + '**', route => route.fulfill({
      json: { listings: [far, street], total: 2, nextOffset: null },
    }));
    await page.goto('/dashboard' + (isMap ? '/map' : '') +
      '?dest_name=Stephansplatz&dest_lat=48.2082&dest_lon=16.3738&max_commute=15&ltv=100');
    const include = page.getByLabel('Include homes with unknown walk times');
    await expect(include).not.toBeChecked();
    await include.check();
    await expect(page.getByText('Street flat', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Too far', { exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(/include_unknown_walk=true/);
    await page.reload();
    await expect(include).toBeChecked();
    await expect(page.getByText('Street flat', { exact: true }).first()).toBeVisible();
    await include.uncheck();
    await expect(page.getByText('Street flat', { exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(/max_commute=15/);
    await expect(page).toHaveURL(/ltv=100/);
  });

  test(view + ' explains the walk limit and restores approximate listings when cleared', async ({ page }) => {
    const isMap = view === 'map';
    await page.route('**/api/listings/' + (isMap ? 'map' : 'top') + '**', route => route.fulfill({
      json: { listings: [home, street], total: 2, nextOffset: null },
    }));
    await page.goto('/dashboard' + (isMap ? '/map' : '') +
      '?dest_name=Stephansplatz&dest_lat=48.2082&dest_lon=16.3738&max_commute=30&ltv=100');
    const cards = isMap ? page.getByTestId('slim-listing-card') : page.getByTestId('listing-financing');
    await expect(cards).toHaveCount(1);
    await expect(page.getByText('Street flat', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Only verified entrances/)).toBeVisible();
    await page.getByRole('button', { name: 'Clear commute filter' }).click();
    await expect(page).not.toHaveURL(/max_commute|dest_lat|dest_lon|dest_name/);
    await expect(page).toHaveURL(/ltv=100/);
    await expect(cards).toHaveCount(2);
  });
}

test('a later result opens at the same registered entrance on the map, keeping search filters', async ({ page, request, baseURL }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL || new URL(baseURL).hostname !== 'localhost' ||
    !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri), 'local database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const base = { run, bezirk: '1210', price_total: 360000, area_m2: 80, rooms: 3, image_url: '/vienna-small.webp',
    processed_at: Math.floor(Date.now() / 1000), source_enum: 'willhaben' };
  const title = 'Garden apartment ' + run;
  const label = 'Johannes-de-la-Salle-Gasse 12, 1210 Wien';
  try {
    const { insertedIds } = await homes.insertMany([
      { ...base, title, description: 'Baurecht', score: 15, url: 'https://fixture.invalid/' + run, coordinate_source: 'exact',
        coordinates: { lat: 48.21, lon: 16.37 }, address: 'Johannes-de-la-Salle-Gasse 12, Top 11, Stiege 2, 1210 Wien' },
      { ...base, title: run, score: 90, url: 'https://fixture.invalid/' + run + '/other', address: '1210 Wien' },
    ]);
    const id = String(insertedIds[0]);
    const endpoint = '/api/listings/map?district=1210&include_leasehold=true&limit=1&focus=' + id;
    const pin = (await (await request.get(endpoint)).json()).listings[0];
    expect(pin).toMatchObject({ _id: id, entrance_label: label, coordinate_source: 'exact',
      coordinates: { lat: 48.299814, lon: 16.389026 } });
    expect((await (await request.get(endpoint + '&max_price=100000')).json()).listings).not.toContainEqual(
      expect.objectContaining({ _id: id }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/dashboard?district=1210&max_price=390000&include_leasehold=true');
    const card = page.getByRole('article').filter({ hasText: title });
    await expect(card).toContainText(label);
    await card.click();
    await expect(page.getByTestId('directions-link')).toHaveAttribute('href', /query=48\.299814,16\.389026$/);
    const full = await page.getByRole('link', { name: 'Full page' }).getAttribute('href');
    await expect(page.getByRole('link', { name: 'Show on map' })).toHaveAttribute('href', /include_leasehold=true/);
    await page.goto(full!);
    await page.getByRole('link', { name: 'Show on map' }).click();
    await expect(page).toHaveURL(/dashboard\/map\?.*district=1210.*max_price=390000.*focus=/);
    const selected = page.getByTestId('selected-card');
    await expect(selected).toContainText(label);
    await expect(selected).not.toContainText('Top 11');
    const marker = page.locator('.entrance-marker:has(.is-selected)');
    await expect(marker).toBeInViewport();
    await expect(page.locator('[aria-pressed=true].map-result')).toContainText(label);
    const map = await page.locator('#map').evaluate(el => {
      const leaflet = (el as HTMLElement & { __map: import('leaflet').Map }).__map;
      return { zoom: leaflet.getZoom(), center: leaflet.getCenter() };
    });
    expect(map.zoom).toBe(18);
    expect(map.center).toMatchObject({ lat: 48.299814, lng: 16.389026 });
    await page.getByTestId('rail-sort').selectOption('price_asc');
    await expect(page).toHaveURL(new RegExp('sort=price_asc.*focus=' + id));
    await expect(selected).toContainText(label);
    await page.getByTestId('layers-btn').click();
    await page.getByTestId('layer-row-listings').click();
    await expect(page.locator('.price-marker')).toHaveCount(0);
    await page.getByTestId('layer-row-listings').click();
    await expect(marker).toHaveCount(1);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await expect(page.locator('.map-deck [aria-pressed=true]')).toContainText(label);
    await expect(marker).toBeInViewport();
    const mobilePin = await marker.evaluate(el => {
      const target = el.getBoundingClientRect();
      const dot = getComputedStyle(el, '::after');
      return {
        tapHeight: target.height,
        labelBottom: el.querySelector('.map-pin')!.getBoundingClientRect().bottom - target.top,
        dotTop: parseFloat(dot.top) - parseFloat(dot.height) / 2,
      };
    });
    expect(mobilePin.tapHeight).toBeGreaterThanOrEqual(44);
    expect(mobilePin.labelBottom).toBeLessThan(mobilePin.dotTop);

    await page.goto('/dashboard?district=1210&max_price=340000&include_leasehold=true');
    await expect(card).toContainText('over budget');
    await card.click();
    await page.getByRole('link', { name: 'Show on map' }).click();
    await expect(page.locator('.map-deck [aria-pressed=true]')).toContainText(label);
    await page.goBack();
    await expect(page).toHaveURL(/max_price=340000/);
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

test('a search entirely outside central Vienna brings the street pin into view', async ({ page }) => {
  const outer = { ...street, bezirk: '1210', street_label: 'Brünner Straße, 1210 Wien',
    coordinates: { lat: 48.2761, lon: 16.4086 } };
  await page.route('**/api/listings/map**', route => route.fulfill({ json: { listings: [outer] } }));
  await page.goto('/dashboard/map?district=1210');
  await expect(page.locator('.price-marker')).toBeInViewport();
  await expect(page.getByTestId('slim-listing-card')).toContainText(outer.street_label);
  await expect(page.locator('.entrance-marker')).toHaveCount(0);
});

test('a Penzing ad with a city-centre publisher pin cannot supply distances or directions', async ({ page, request, baseURL }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL || new URL(baseURL).hostname !== 'localhost' ||
    !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri), 'local database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  try {
    const { insertedId } = await homes.insertOne({
      run, title: 'Dachterrasse in Penzing ' + run, bezirk: '1140', address: 'Wien, 14. Bezirk, Penzing',
      source_enum: 'willhaben', url: 'https://fixture.invalid/' + run, image_url: '/vienna-small.webp',
      price_total: 360000, area_m2: 75, rooms: 3, score: 90, processed_at: Math.floor(Date.now() / 1000),
      coordinate_source: 'publisher', coordinates: { lat: 48.208355, lon: 16.372503 },
    });
    const expected = { _id: String(insertedId), coordinate_source: 'district', transit: null,
      coordinates: { lat: 48.206, lon: 16.2598 } };
    for (const endpoint of ['top', 'map']) {
      const result = await request.get('/api/listings/' + endpoint + '?district=1140');
      expect((await result.json()).listings).toContainEqual(expect.objectContaining(expected));
    }
    const detail = await request.get('/api/listings/' + insertedId);
    expect(await detail.json()).toMatchObject({ ...expected, places: null, coordinate_precision_m: null });
    await page.goto('/dashboard/listings/' + insertedId);
    const nearby = page.getByRole('region', { name: 'Location map' });
    await expect(nearby).toContainText('Area overview');
    await expect(nearby.locator('a[href*="origin="]')).toHaveCount(0);
    await page.getByRole('link', { name: 'Show on map' }).click();
    await expect(page.getByTestId('selected-card')).toContainText('District only');
    await expect(page.getByTestId('selected-card')).toContainText('Location too imprecise');
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

test('list, details and map recheck a project address without upgrading neighbouring landmarks', async ({ page, request, baseURL }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL || new URL(baseURL).hostname !== 'localhost' ||
    !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri), 'local database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const base = { run, bezirk: '1170', address: 'Wien, 17. Bezirk, Hernals', source_enum: 'willhaben',
    image_url: '/vienna-small.webp', processed_at: Math.floor(Date.now() / 1000), price_total: 360000,
    area_m2: 75, rooms: 3, score: 90 };
  const url = 'https://fixture.invalid/' + run;
  const label = 'Sandleitengasse 68, 1170 Wien';
  try {
    const { insertedIds } = await homes.insertMany([
      { ...base, url, title: 'Wohnung mit Balkon || Sandleitengasse 68',
        coordinate_source: 'publisher', coordinates: { lat: 48.22572, lon: 16.307617 } },
      { ...base, url: url + '/street', title: 'Altbau in der Mayssengasse' },
      { ...base, url: url + '/area', title: 'Nähe Sandleitengasse 68' },
    ]);
    const ids = Object.values(insertedIds).map(String);
    const expected = [
      { _id: ids[0], coordinate_source: 'exact', entrance_label: label, coordinates: { lat: 48.223746, lon: 16.306636 } },
      { _id: ids[1], coordinate_source: 'street', street_label: 'Mayssengasse, 1170 Wien' },
      { _id: ids[2], coordinate_source: 'district', transit: null },
    ];
    for (const endpoint of ['top', 'map']) {
      const result = await request.get('/api/listings/' + endpoint + '?district=1170');
      expect((await result.json()).listings).toEqual(expect.arrayContaining(expected.map(row => expect.objectContaining(row))));
    }
    const detail = await request.get('/api/listings/' + ids[0]);
    expect(await detail.json()).toMatchObject(expected[0]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/dashboard/listings/' + ids[0]);
    const nearby = page.getByRole('region', { name: 'Location map' });
    await expect(nearby.getByRole('link', { name: /Walking minutes in Google Maps/ }))
      .toHaveAttribute('href', /origin=48.223746%2C16.306636&/);
    await page.goto('/dashboard/map?district=1170&focus=' + ids[0]);
    await expect(page.getByTestId('selected-card')).toContainText(label);
    await expect(page.locator('.entrance-marker[aria-label*="Sandleitengasse 68"]')).toBeInViewport();
    await expect(page.locator('.price-marker[aria-label^="Street only · Mayssengasse"]')).toHaveCount(1);
    await expect(page.locator('.price-marker[aria-label^="District only · Nähe Sandleitengasse"]')).toHaveCount(1);
    await page.getByTestId('layers-btn').click();
    await page.getByLabel('Verified entrances only').check();
    await expect(page.locator('.price-marker[aria-label^="District only"], .price-marker[aria-label^="Street only"]')).toHaveCount(0);
    await expect(page.getByTestId('selected-card')).toContainText(label);
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
