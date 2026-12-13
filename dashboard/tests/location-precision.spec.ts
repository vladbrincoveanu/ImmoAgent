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
    address: '1220 Wien', coordinates: { lat: 48.21, lon: 16.61 }, coordinate_source: 'publisher',
  };
  await page.route('**/api/listings/map**', route => route.fulfill({ json: { listings: [home, street, edge] } }));
  await page.goto('/dashboard/map');
  const markers = page.locator('.price-marker');
  await expect(markers).toHaveCount(3);
  // The border pin is outside the initial viewport, so it has no sidebar card yet.
  await expect(page.locator('.price-marker[aria-label="Approximate pin · Outer district flat"]')).toHaveCount(1);
  await expect(markers.filter({ hasText: 'Street' })).toHaveCount(1);
  await expect(page.getByTestId('slim-listing-card').filter({ hasText: 'Street only' })).toHaveCount(1);
  await page.getByTestId('layers-btn').click();
  await page.getByLabel('Verified entrances only').check();
  await expect(markers).toHaveCount(1);
  await expect(page.getByTestId('slim-listing-card')).toContainText('Verified entrance');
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
  await page.goto('/dashboard/map');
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
