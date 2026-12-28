import { expect, test } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';
import { settled, zoom } from './map-fixture';

seedListings(purchases);

test('a map opened on one home loads the area the buyer moves to and keeps that home', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { listings } = await (await request.get('/api/listings/map?district=1010&sort=price_asc')).json();
  const [home, other] = listings;
  // An area around the other home alone. The linked home stays, but not past the buyer's filters.
  const { lat, lon } = other.coordinates;
  const area = '&bounds=' + [lat - .0005, lon - .0005, lat + .0005, lon + .0005].join(',');
  const ids = async (search: string) => (await (await request.get('/api/listings/map?' + search)).json())
    .listings.map((row: { _id: string }) => row._id).sort();
  expect(await ids('district=1010' + area)).toEqual([other._id]);
  expect(await ids('district=1010&focus=' + home._id + area)).toEqual([home._id, other._id].sort());
  expect(await ids('district=1010&min_rooms=4&focus=' + home._id + area)).toEqual([]);

  const areas: string[] = [];
  let answer: 'slow' | 'broken' | undefined;
  let release = () => {};
  await page.route('**/api/listings/map?*bounds=*', async route => {
    areas.push(new URL(route.request().url()).searchParams.get('bounds')!);
    if (answer === 'broken') return route.fulfill({ status: 503, json: { error: 'Database unavailable' } });
    if (answer === 'slow') await new Promise<void>(resolve => { release = resolve; });
    return route.continue();
  });
  await page.goto('/dashboard/map?district=1010&focus=' + home._id);
  const selected = page.getByTestId('selected-card');
  await expect(selected).toContainText(home.title);
  await settled(page);
  expect(areas).toEqual([]);

  answer = 'slow';
  await zoom(page, 'out');
  await expect(page.getByText('Loading homes in this area…')).toBeVisible();
  release();
  await expect(page.getByText('Loading homes in this area…')).toHaveCount(0);
  await expect(selected).toContainText(home.title);

  answer = 'broken';
  await zoom(page, 'out');
  await expect(page.getByText('Couldn’t load this area.')).toBeVisible();
  await expect(selected).toContainText(home.title);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('compact-listings-strip')).toContainText(home.title);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByText('Couldn’t load this area.')).toBeVisible();
  answer = undefined;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Couldn’t load this area.')).toHaveCount(0);
  await expect(selected).toContainText(home.title);
  expect(new Set(areas).size).toBeGreaterThan(1);
});
