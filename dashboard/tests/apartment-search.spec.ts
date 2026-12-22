import { test, expect } from './streamed-page';

test('phone visitors can set a budget and search from the first screen in either language', async ({ page }) => {
  for (const [path, name] of [['/', 'Homes for sale'], ['/de', 'Wohnungen kaufen']]) {
    await page.setViewportSize({ width: 375, height: 600 });
    await page.goto(path);
    const search = page.getByRole('search', { name });
    await expect(search).toBeInViewport({ ratio: 1 });
    await search.getByRole('button').click();
    await expect(page).toHaveURL(/\/dashboard\?max_price=400000&unfinanceable=true$/);
  }
});

test('the budget changes the headline, the map links and the search together', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('search', { name: 'Homes for sale' });
  const map = page.locator('.budget-canvas');
  await expect(search.getByLabel('District').locator('option')).toHaveCount(24);
  await expect(map.locator('a')).toHaveCount(23);
  await search.getByRole('slider').press('ArrowLeft');
  await search.getByRole('slider').press('ArrowLeft');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Where can you buy in Vienna for €350,000?');
  await expect(search.getByRole('slider')).toHaveAttribute('aria-valuetext', /^€350,000/);
  await expect(map.locator('a[href="/dashboard?district=1220&max_price=350000&unfinanceable=true"]')).toHaveText('22');
  await search.getByLabel('District').selectOption('1020');
  await expect(page.locator('.budget figcaption')).toContainText('2. Leopoldstadt');
  await search.getByRole('button').click();
  await expect(page).toHaveURL(/\/dashboard\?district=1020&max_price=350000&unfinanceable=true$/);
  await expect(page.getByRole('combobox', { name: 'District', exact: true })).toHaveValue('1020');
  await expect(page.getByLabel('Max price (€)')).toHaveValue('350000');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Map', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/map\?district=1020&max_price=350000&unfinanceable=true$/);
  await nav.getByRole('link', { name: 'Listings' }).click();
  await expect(page).toHaveURL(/\/dashboard\?district=1020&max_price=350000&unfinanceable=true$/);
});

test('a click on the map opens that district within the budget', async ({ page }) => {
  await page.goto('/');
  // Click the number. The middle of a district's bounding box can lie outside it.
  const label = (await page.locator('.budget-canvas text', { hasText: /^10$/ }).boundingBox())!;
  await page.mouse.click(label.x + label.width / 2, label.y + label.height / 2);
  await expect(page).toHaveURL(/\/dashboard\?district=1100&max_price=400000&unfinanceable=true$/);
});

test('the budget search works without the map shapes, and the map respects reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const shape = page.locator('.budget-canvas a path').first();
  await expect(shape).toHaveCSS('animation-name', 'none');
  await expect(shape).toHaveCSS('transition-duration', '0s');
  await page.route('**/vienna-districts.geojson', route => route.abort());
  await page.reload();
  const search = page.getByRole('search', { name: 'Homes for sale' });
  await search.getByLabel('District').selectOption('1070');
  await search.getByRole('button').click();
  await expect(page).toHaveURL(/district=1070&max_price=400000&unfinanceable=true$/);
});

test('co-op search uses monthly rent, preserving a district even with no matches', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('search', { name: 'Co-op rentals' });
  await search.getByRole('button').click();
  // Nothing was chosen, so the address carries no empty filters.
  await expect(page).toHaveURL(url => url.pathname === '/coop' && !url.search);
  await page.goto('/');
  await search.getByLabel('District').selectOption('1040');
  await search.getByLabel('Monthly rent').selectOption('750-999');
  await search.getByRole('button').click();
  await expect(page).toHaveURL(/\/coop\?bezirk=1040&rent=750-999$/);
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1040');
  await expect(page.getByTestId('filter-rent-750-999').locator('input')).toBeChecked();
});

test('mobile menu closes with Escape and filters apply as one search', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Open menu' });
  await trigger.click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('link', { name: 'Listings', exact: true }).click();
  await page.getByRole('button', { name: 'Open filters' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'District', exact: true }).selectOption('1070');
  await dialog.getByLabel('Max price (€)').fill('450000');
  await dialog.getByLabel('Buyer profile').selectOption('budget_buyer');
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/district=1070.*max_price=450000.*profile=budget_buyer/);
  await expect(dialog).toHaveCount(0);
});

test('landing fits small phones, tablets and desktops and preserves alert confirmations', async ({ page }) => {
  await page.goto('/?confirmed=ok');
  await expect(page.getByText(/Alert confirmed/)).toBeVisible();
  for (const width of [320, 390, 768, 820, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole('link', { name: 'Pro alerts and MCP' })).toBeInViewport();
    await expect(page.getByRole('search', { name: 'Homes for sale' }).getByRole('button')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('map distinguishes fetch failures from a search with no results and retries', async ({ page }) => {
  let failed = false;
  await page.route('**/api/listings/map?*', route => {
    if (failed) return route.fulfill({ json: { listings: [] } });
    failed = true;
    return route.fulfill({ status: 503, json: { error: 'Database unavailable' } });
  });
  await page.goto('/dashboard/map?sort=score_desc');
  await expect(page.getByText('Couldn’t load listings.')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No listings match your filters.')).toBeVisible();
});

test('listing, map, co-op and alert controls fit narrow screens', async ({ page }) => {
  for (const route of ['/dashboard', '/dashboard/map', '/coop', '/coop/private', '/alerts']) {
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth),
        { message: route + ' at ' + width }).toBe(width);
    }
  }
});

test('browser history restores the selected filters', async ({ page }) => {
  await page.goto('/dashboard?district=1090');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByLabel('Buyer profile').selectOption('budget_buyer');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/district=1090&profile=budget_buyer/);
  await page.goBack();
  await page.getByRole('button', { name: 'Open filters' }).click();
  await expect(page.getByLabel('Buyer profile')).toHaveValue('default');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('combobox', { name: 'District', exact: true })).toHaveValue('1090');
  await page.goForward();
  await page.getByRole('button', { name: 'Open filters' }).click();
  await expect(page.getByLabel('Buyer profile')).toHaveValue('budget_buyer');
  await page.keyboard.press('Escape');
});

test('buyer preferences persist across the map, mobile drawer and unlimited price search', async ({ page }) => {
  await page.goto('/dashboard?max_price=500000');
  await page.getByLabel('Max price (€)').clear();
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByLabel('Min rooms').fill('2.5');
  await page.getByLabel('Min area (m²)').fill('55');
  await page.getByLabel('Built from').fill('1964');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/min_rooms=2.5&min_area=55&min_year=1964$/);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map', exact: true }).click();
  await page.getByTestId('filters-btn').click();
  await expect(page.getByLabel('Min rooms')).toHaveValue('2.5');
  await expect(page.getByLabel('Max price (€)')).toHaveValue('');
  await page.getByLabel('Min rooms').fill('3');
  await page.getByTestId('filter-apply').click();
  await expect(page).toHaveURL(/min_rooms=3&min_area=55&min_year=1964$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard' + new URL(page.url()).search);
  await page.getByRole('button', { name: 'Open filters' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Built from')).toHaveValue('1964');
  await dialog.getByLabel('Min area (m²)').clear();
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/\/dashboard\?min_rooms=3&min_year=1964$/);
});

test('Share copies the public search without tokens or private commute and financing details', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.goto('/dashboard?district=1020&sources=wohnnet%2Cfindmyhome&max_price=350000&commission_free=true&min_energy_class=A%2B&include_indefinitely_rented=true&include_leasehold=true&dest_name=Home&dest_lat=48.2&dest_lon=16.3&max_equity=50000&token=test#private');
  await page.getByRole('button', { name: 'Share search' }).click();
  await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'https://immo-wien.xyz/dashboard?district=1020&sources=wohnnet%2Cfindmyhome&max_price=350000&commission_free=true&min_energy_class=A%2B&include_indefinitely_rented=true&include_leasehold=true'
  );
});

test('mobile sharing offers a selectable public link when clipboard access is unavailable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/coop?bezirk=1220&rooms=2&rooms=3&token=test');
  await page.getByRole('button', { name: 'Open menu' }).click();
  const prompt = page.waitForEvent('dialog');
  const click = page.getByRole('button', { name: 'Share search' }).click();
  const dialog = await prompt;
  const link = dialog.defaultValue();
  await dialog.dismiss();
  await click;
  expect(link).toBe('https://immo-wien.xyz/coop?bezirk=1220&rooms=2&rooms=3');
});
