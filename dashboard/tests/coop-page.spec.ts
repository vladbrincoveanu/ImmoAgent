import { test, expect } from '@playwright/test';
import { coopOffers, seedListings } from './listings-fixture';

seedListings(coopOffers);

// Verifies /coop renders co-op RENTALS (which the purchase-tuned map view
// filters out) against seeded local Mongo. Asserts real DOM, not screenshots.
test.describe('/coop co-op listings page', () => {
  test('renders only co-op units with full details, no console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.goto('/coop');

    // Page + heading present
    await expect(page.getByRole('heading', { name: 'Co-op flats' })).toBeVisible();

    // RENTALS-ONLY: exactly the two confirmed-rental (buyable:false) units. All
    // six controls excluded — the buy-option unit (buyable:true), the legacy row
    // without a buyable flag, the non-coop purchase, the mis-tagged Willhaben
    // "co-op" (coop_source=willhaben), a real Wien rental outside the livable-area
    // floor (garage/storage), and a real rental outside Wien entirely.
    const items = page.getByTestId('coop-item');
    await expect(items).toHaveCount(2);
    await expect(page.getByTestId('coop-count')).toHaveText('2 matches');
    await expect(page.locator('body')).not.toContainText('450.000');
    await expect(page.locator('body')).not.toContainText('WILLHABEN-COOP-CONTROL');
    await expect(page.locator('body')).not.toContainText('BUYOPTION-CONTROL');
    await expect(page.locator('body')).not.toContainText('LEGACY-CONTROL');
    await expect(page.locator('body')).not.toContainText('STEYR-CONTROL');
    await expect(page.locator('body')).not.toContainText('GARAGE-CONTROL');
    // No buy-option badge exists anywhere on this rentals-only page.
    await expect(page.getByTestId('coop-buyoption')).toHaveCount(0);

    // Newest first: 1130 OEVW (processed 1h ago) before 1220 OESW (3 days ago)
    const first = items.nth(0);
    await expect(first.getByTestId('coop-address')).toContainText('Thomas-Morus-Gasse 2-12');
    await expect(first.getByTestId('coop-district')).toHaveText('1130');
    await expect(first.getByTestId('coop-rooms')).toHaveText('3 rooms');
    await expect(first.getByTestId('coop-rent')).toContainText('€550');
    await expect(first.getByTestId('coop-dev')).toHaveText('OEVW');

    const second = items.nth(1);
    await expect(second.getByTestId('coop-address')).toContainText('Erzherzog-Karl-Straße 140');
    await expect(second.getByTestId('coop-district')).toHaveText('1220');
    await expect(second.getByTestId('coop-rent')).toContainText('€945');
    await expect(second.getByTestId('coop-area')).toContainText('70');

    // The 1130 unit has a resolved builder_url → links to the builder's own
    // reservation page, NOT to mygewo and NOT to willhaben.
    const firstHref = await first.getByRole('link').first().getAttribute('href');
    expect(firstHref).toBe('https://www.oevw.at/suche/6127-leopoldauer-strasse-157a-2-23');
    expect(firstHref).not.toContain('mygewo.at');
    expect(firstHref).not.toContain('willhaben');
    await expect(first.getByRole('button', { name: 'Ask Muse' })).toHaveCount(0);
    await expect(second.getByRole('button', { name: 'Ask Muse' })).toHaveCount(0);

    // Keep the apartment visible even when we only have the aggregator's URL.
    const secondHref = await second.getByRole('link').first().getAttribute('href');
    expect(secondHref).toMatch(/^\/dashboard\/listings\/[a-f0-9]{24}$/);
    await page.goto(secondHref!);
    await expect(page.getByRole('main')).toContainText('Provider link unavailable');
    await expect(page.getByRole('button', { name: 'Ask Muse' })).toHaveCount(0);
    await expect(page.locator('a[href*="mygewo.at"]')).toHaveCount(0);

    expect(errors).toHaveLength(0);
  });

  test('district / rooms / rent / capital / feature / builder filters narrow the list via GET params', async ({ page }) => {
    // District filter: only the 1130 unit remains.
    await page.goto('/coop?bezirk=1130');
    await expect(page.getByTestId('coop-item')).toHaveCount(1);
    await expect(page.getByTestId('coop-count')).toHaveText('1 match');
    await expect(page.getByTestId('coop-address')).toContainText('Thomas-Morus-Gasse 2-12');

    // Rent bucket €500–749 keeps the 1130 (€550) unit, drops the 1220 (€945) one.
    await page.goto('/coop?rent=500-749');
    await expect(page.getByTestId('coop-item')).toHaveCount(1);
    await expect(page.getByTestId('coop-address')).toContainText('Thomas-Morus-Gasse 2-12');

    // Both seeded rentals are 3-Zimmer, so the "4+" Zimmer bucket yields the empty state.
    await page.goto('/coop?rooms=4');
    await expect(page.getByTestId('coop-item')).toHaveCount(0);
    await expect(page.getByTestId('coop-empty')).toBeVisible();

    // Only the 1220 unit has a Balkon.
    await page.goto('/coop?feature=Balkon');
    await expect(page.getByTestId('coop-item')).toHaveCount(1);
    await expect(page.getByTestId('coop-address')).toContainText('Erzherzog-Karl-Straße 140');

    // Freiflächen is OR-within-category, like mygewo's own checkboxes (confirmed
    // live: checking a 2nd amenity there WIDENS the count, it doesn't narrow it).
    // 1220 has Balkon, 1130 has Terrasse — checking both must return BOTH units,
    // not the (empty) intersection an AND implementation would produce.
    await page.goto('/coop?feature=Balkon&feature=Terrasse');
    await expect(page.getByTestId('coop-item')).toHaveCount(2);

    // Bauträger filter: only OEVW's 1130 unit remains.
    await page.goto('/coop?bautraeger=OEVW');
    await expect(page.getByTestId('coop-item')).toHaveCount(1);
    await expect(page.getByTestId('coop-address')).toContainText('Thomas-Morus-Gasse 2-12');

    // The district dropdown preserves selection.
    await page.goto('/coop?bezirk=1220');
    await expect(page.getByTestId('filter-bezirk')).toHaveValue('1220');
    await expect(page.getByTestId('coop-item')).toHaveCount(1);
    await expect(page.getByTestId('coop-address')).toContainText('Erzherzog-Karl-Straße 140');
  });

  for (const feed of ['/coop', '/coop/private']) {
    test(`districts remain selectable without matching inventory on ${feed}`, async ({ page }) => {
      await page.goto(`${feed}?bezirk=02`);
      const district = page.getByRole('combobox', { name: 'District', exact: true });
      await expect(district).toHaveValue('1020');
      await expect(district.locator('option')).toHaveCount(24);
      await district.selectOption({ label: '22. Donaustadt' });
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(page).toHaveURL(/bezirk=1220/);
      await expect(district).toHaveValue('1220');
    });
  }

  test('nav header exposes a single Co-op link', async ({ page }) => {
    await page.goto('/dashboard');
    const link = page.getByRole('link', { name: 'Co-op' });
    await expect(link).toHaveAttribute('href', '/coop');
  });

  test('both co-op feeds live under one tab with a sub-tab switcher', async ({ page }) => {
    await page.goto('/coop');
    const tabs = page.getByTestId('coop-tabs');
    await expect(tabs.getByTestId('coop-tab-offers')).toHaveAttribute('aria-current', 'page');

    await tabs.getByTestId('coop-tab-private').click();
    await expect(page).toHaveURL(/\/coop\/private$/);
    // The switcher survives the crossing — otherwise the private feed is a
    // dead end and the consolidation only works in one direction.
    await expect(page.getByTestId('coop-tab-private')).toHaveAttribute('aria-current', 'page');
    await page.getByTestId('coop-tab-offers').click();
    await expect(page).toHaveURL(/\/coop$/);
  });
});

test('a co-op offer opens its own monthly rent pin on the map', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/coop?bezirk=1220');
  await page.getByRole('link', { name: 'Show on map' }).click();
  await expect(page.getByTestId('genossenschaft-btn')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('selected-card')).toContainText('Erzherzog-Karl-Straße 140, 1220 Wien');
  const pin = page.locator('.entrance-marker:has(.is-selected)');
  await expect(pin).toContainText('€945/mo');
  await pin.click({ trial: true });
});

test('the district map and rent ordering keep the current search and its repeated filters', async ({ page }) => {
  await page.goto('/coop?feature=Terrasse&feature=Balkon');
  const offers = page.getByTestId('coop-item');
  await expect(offers).toHaveCount(2);
  const sort = page.getByRole('combobox', { name: 'Sort results' });
  await sort.selectOption('size');
  await expect(offers.first().getByTestId('coop-rent')).toContainText('€945');
  await sort.selectOption('rent');
  await expect(offers.first().getByTestId('coop-rent')).toContainText('€550');

  const map = page.getByRole('complementary', { name: 'District map' });
  await offers.first().getByRole('link', { name: /Visit provider/ }).focus();
  await expect(map.locator('p')).toHaveText('Hietzing · 1 match');
  const donaustadt = map.getByRole('button', { name: /Donaustadt/ });
  await donaustadt.press('Enter');
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1220');
  await expect(page.getByTestId('coop-count')).toHaveText('1 match');
  await expect(sort).toHaveValue('rent');
  expect(new URL(page.url()).searchParams.getAll('feature')).toEqual(['Terrasse', 'Balkon']);
  await map.getByRole('button', { name: 'All districts' }).click();
  await expect(offers).toHaveCount(2);
  await page.getByTestId('filter-apply').click();
  await expect(sort).toHaveValue('rent');
});

test.describe('co-op searches on touchscreens', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test('saved filters keep the rent in view and can be reopened', async ({ page }) => {
    await page.goto('/coop?feature=Balkon');
    await expect(page.getByTestId('coop-rent')).toBeInViewport();
    await page.getByRole('button', { name: 'Filters (1)' }).tap();
    await expect(page.getByRole('checkbox', { name: 'Balcony' })).toBeChecked();
  });

  test('open the map and choose a district', async ({ page }) => {
    await page.goto('/coop');
    await expect(page.getByTestId('coop-rent').first()).toBeInViewport();
    await page.getByRole('button', { name: 'Map', exact: true }).tap();
    const map = page.getByRole('complementary', { name: 'District map' });
    await expect(map.locator('svg path')).toHaveCount(23);
    await map.locator('g').filter({ hasText: 'Hietzing' }).locator('path').tap();
    await expect(page.getByTestId('filter-bezirk')).toHaveValue('1130');
    await expect(page.getByTestId('coop-count')).toHaveText('1 match');
    await expect(map).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
});

test('searching from a saved co-op link retains and exposes each older filter', async ({ page }) => {
  await page.goto('/coop?bautraeger=OEVW&rooms=2&rooms=3&area=51-74&area=75-99');
  const filters = page.getByRole('button', { name: 'Filters (5)' });
  await expect(filters).toBeVisible();
  await page.getByTestId('filter-bezirk').selectOption('1220');
  await page.getByTestId('filter-apply').click();
  await expect(page.getByTestId('coop-empty')).toBeVisible();
  const search = new URL(page.url()).searchParams;
  expect(search.getAll('rooms')).toEqual(['2', '3']);
  expect(search.getAll('area')).toEqual(['51-74', '75-99']);
  expect(search.get('bautraeger')).toBe('OEVW');
  await filters.click();
  await page.getByRole('checkbox', { name: 'OEVW' }).uncheck();
  await page.getByTestId('filter-apply').click();
  await expect(page.getByTestId('coop-dev')).toHaveText('OESW');
  await expect(page.getByRole('button', { name: 'Filters (4)' })).toBeVisible();
});
