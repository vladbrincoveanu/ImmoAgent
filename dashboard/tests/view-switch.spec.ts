import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

for (const width of [1280, 375]) {
  test(`list and map are two views of one search at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.goto('/dashboard?max_price=900000&min_rooms=2');
    const views = page.getByRole('navigation', { name: 'View' });
    await expect(views.getByRole('link', { name: 'List' })).toHaveAttribute('aria-current', 'page');
    await views.getByRole('link', { name: 'Map' }).click();
    await expect(page).toHaveURL(/\/dashboard\/map\?max_price=900000&min_rooms=2$/);
    await expect(views.getByRole('link', { name: 'Map' })).toHaveAttribute('aria-current', 'page');

    // The menu has one entry for both, and it stays marked on the map.
    const menu = page.locator('#site-links');
    await expect(menu.locator('a[href^="/dashboard/map"]')).toHaveCount(0);
    await expect(menu.locator('a[href^="/dashboard?"]')).toHaveAttribute('aria-current', 'page');

    await views.getByRole('link', { name: 'List' }).click();
    await expect(page).toHaveURL(/\/dashboard\?max_price=900000&min_rooms=2$/);
  });
}

test('the map shows the homes of the list, in the same order', async ({ page, request }) => {
  for (const search of ['', 'district=1010', 'max_price=400000', 'sort=price_asc']) {
    const ids = async (feed: string) => (await (await request.get(`/api/listings/${feed}&${search}`)).json())
      .listings.map((home: { _id: string }) => home._id);
    const list = await ids('top?ranking=location');
    expect(list.length).toBeGreaterThan(1);
    expect(await ids('map?')).toEqual(list);
  }
  // A linked home keeps its place, and only shows if it passes the filters.
  const { listings: all } = await (await request.get('/api/listings/map')).json();
  const last = all.at(-1);
  const focused = async (search: string) => (await (await request.get(`/api/listings/map?focus=${last._id}${search}`)).json()).listings;
  expect((await focused('')).at(-1)._id).toBe(last._id);
  expect((await focused('&min_score=' + Math.floor(last.score ?? 0) + 1)).map((home: { _id: string }) => home._id)).not.toContain(last._id);
  expect((await focused('&sort=price_asc&max_price=' + (last.price_total - 1))).map((home: { _id: string }) => home._id)).not.toContain(last._id);
  // Both open with the same shared first page.
  await page.goto('/dashboard');
  const cards = await page.locator('.listing-card h2').allTextContents();
  await page.goto('/dashboard/map');
  await expect(page.getByTestId('slim-listing-card').getByTestId('title')).toHaveText(cards.map(title => title.trim()));
});

test('applying unchanged map filters keeps the commute limit', async ({ page }) => {
  const query = 'dest_name=Karlsplatz&dest_lat=48.2019&dest_lon=16.3695&max_commute=15';
  await page.goto('/dashboard/map?' + query);
  await page.getByTestId('filters-btn').click();
  await expect(page.getByTestId('commute-destination')).toHaveValue('Karlsplatz');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(new URL(page.url()).search.slice(1)).toBe(query);
});

for (const path of ['/dashboard', '/dashboard/map']) {
  test(`browser Back closes a listing opened on ${path}`, async ({ page }) => {
    await page.goto('/legal');
    await page.goto(path + '?district=1010');
    await expect(page.getByTestId('recent-listings')).toHaveCount(0);
    if (path === '/dashboard') await page.locator('.listing-card a').first().click();
    else {
      await page.getByTestId('slim-listing-card').first().click();
      await page.getByTestId('view-listing-cta').click();
    }
    const dialog = page.getByRole('dialog', { name: 'Property details' });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/district=1010&listing=[a-f0-9]{24}$/);
    await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(path === '/dashboard' ? page.locator('.listing-card a').first() : page.getByTestId('view-listing-cta')).toBeFocused();
    await expect(page).toHaveURL(new RegExp(path + '\\?district=1010$'));

    // Closing uses up the same history entry, and a reloaded listing closes in place.
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.reload();
    await dialog.getByRole('button', { name: /^Back to/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(path + '\\?district=1010$'));
  });
}

test('a listing card is a link with the price in its description', async ({ page, context }) => {
  await page.goto('/dashboard?district=1010');
  const link = page.getByRole('link', { name: 'Fixture flat 1' });
  await expect(link).toHaveAccessibleDescription(/€300,000.*70 m².*3 rooms/);
  const [tab] = await Promise.all([context.waitForEvent('page'), link.click({ modifiers: ['ControlOrMeta'] })]);
  await expect(tab).toHaveURL(/\/dashboard\/listings\/[a-f0-9]{24}\?district=1010/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The whole card opens the listing, including its transit times.
  await page.goto('/dashboard?district=1010&profile=retiree');
  const distances = page.getByTestId('transit-distances').first();
  await distances.scrollIntoViewIfNeeded();
  const box = (await distances.boundingBox())!;
  await page.mouse.click(box.x + 5, box.y + 5);
  await expect(page.getByRole('dialog', { name: 'Property details' })).toBeVisible();
});

test('the co-op map switches to the co-op list with the same filters', async ({ page }) => {
  await page.goto('/dashboard/map?genossenschaft=true&district=1220&max_price=900&min_rooms=2.5&min_area=50');
  await page.getByRole('navigation', { name: 'View' }).getByRole('link', { name: 'List' }).click();
  await expect(page).toHaveURL(/\/coop\?bezirk=1220&rent_max=900&rooms_min=2\.5&area_min=50$/);
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1220');
  // The carried half room must not block the next search.
  await page.getByTestId('filter-q').fill('Gasse');
  await page.getByTestId('filter-apply').click();
  await expect(page).toHaveURL(/q=Gasse&.*rooms_min=2\.5/);
});
