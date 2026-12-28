import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';
import { proTest } from './pro-fixture';

test.describe('district price comparisons', () => {
  seedListings(() => purchases().slice(3).map((ad, i) => ({
    ...ad, bezirk: [2, '02', '1020'][i], price_total: [190000, 193000, 217000][i],
    source_enum: i === 2 ? 'immo_kurier' : 'willhaben',
  })));
  proTest('withholds discount matches when there are fewer than ten homes', async ({ request }) => {
    const response = await request.get('/api/listings/top?ranking=location&standard_scores=1&sources=willhaben' +
      '&district=1020&below_avg_pct=4&sort=price_asc&offset=1&limit=1');
    expect(await response.json()).toMatchObject({ inventoryTotal: 0, nextOffset: null, listings: [] });
    const ordinary = await request.get('/api/listings/top?district=1020&sort=price_asc&offset=1&limit=1');
    expect(await ordinary.json()).toMatchObject({ inventoryTotal: 3, nextOffset: 2,
      listings: [{ bezirk: '1020', price_total: 193000, price_vs_avg_pct: null }] });
  });
});

test('retry, paging and Refresh always request the same ranking', async ({ page }) => {
  const ad = { title: 'Flat by the park', image_url: '/vienna-small.webp', price_total: 375000, score: 74 };
  let requests = 0;
  await page.route('**/api/listings/top**', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.has('standard_scores')).toBe(false);
    if (!requests++) return route.fulfill({ status: 503, json: { error: 'Transient failure' } });
    const next = params.has('offset');
    return route.fulfill({ json: {
      nextOffset: next ? null : 1, inventoryTotal: 2,
      listings: [{ ...ad, _id: next ? 'second' : 'home' }],
    } });
  });
  await page.goto('/dashboard?district=1020');
  await expect(page.locator('.listing-card')).toContainText('Score 74');
  await page.getByRole('button', { name: 'Load more listings' }).click();
  await expect(page.locator('.listing-card')).toContainText(['Score 74', 'Score 74']);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('.listing-card')).toHaveCount(1);
  await expect(page.getByText(/Showing standard scores/)).toHaveCount(0);
  expect(requests).toBeGreaterThanOrEqual(4);
});

test('empty purchase inventory explains the state and links to co-op inventory', async ({ page }) => {
  await page.route('**/api/listings/top**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ listings: [], total: 0 }),
    });
  });

  await page.goto('/dashboard?sort=score_desc');

  await expect(page.getByTestId('dashboard-empty')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No active purchase listings' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Browse co-op flats' })).toHaveAttribute('href', '/coop');
  await expect(page.getByText('No listings found.')).toHaveCount(0);
});

test('listing API failure shows retry state instead of empty inventory state', async ({ page }) => {
  await page.route('**/api/listings/top**', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Database unavailable' }),
    });
  });

  await page.goto('/dashboard?sort=score_desc');

  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry loading listings' })).toBeVisible();
  await expect(page.getByTestId('dashboard-empty')).toHaveCount(0);
});

test('says that rankings are being prepared on the list, the map and an opened home', async ({ page }) => {
  let requests = 0;
  const pending = { status: 503, json: { error: 'Rankings are being prepared.', code: 'ranking_pending' } };
  await page.route('**/api/listings/top**', route => {
    requests++;
    return route.fulfill(pending);
  });
  await page.route('**/api/listings/map?*', route => route.fulfill(pending));
  await page.goto('/dashboard?sort=price_asc');
  await expect(page.getByTestId('dashboard-error')).toContainText('Rankings are being prepared');
  await expect(page.getByTestId('dashboard-empty')).toHaveCount(0);
  // Asking again at once cannot help.
  expect(requests).toBe(1);
  await page.goto('/dashboard/map?sort=price_asc');
  await expect(page.getByText('Rankings are being prepared.')).toBeVisible();
  await expect(page.getByText('No listings match your filters.')).toHaveCount(0);

  const id = 'a'.repeat(24);
  const ad = { _id: id, title: 'Flat by the park', url: 'https://www.willhaben.at/iad/1', bezirk: '1020', price_total: 375000,
    area_m2: 65, rooms: 2, image_url: '/vienna-small.webp', possession: 'unknown' };
  await page.route('**/api/listings/top**', route => route.fulfill({ json: { listings: [ad], nextOffset: null, inventoryTotal: 1 } }));
  await page.route('**/api/listings/' + id, route => route.fulfill({ json: { ...ad, ranking_pending: true } }));
  await page.goto('/dashboard?sort=price_asc');
  await page.locator('.listing-card').getByText('Flat by the park').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('ranking-pending')).toContainText('may disclose a tenancy or a different price');
  await expect(dialog).toContainText('€375,000');

  await page.goto('/dashboard/shortlist#' + id);
  await expect(page.getByRole('article')).toContainText('Another ad for this home may disclose a tenancy');
  // A tenancy known from a linked ad must not look as if it had ended.
  await page.evaluate(id => sessionStorage.setItem('immo-wien.buyer-watch',
    JSON.stringify([{ id, label: 'Watched flat', terms: '€375,000 · Open-ended tenancy' }])), id);
  await page.goto('/buyer-check');
  const watched = page.getByRole('region', { name: 'Watched apartments' });
  await expect(watched).toContainText('Check failed');
  await expect(watched).not.toContainText('Handover unclear');
});

test('a failed search keeps the previous homes on screen and says they may not match', async ({ page }) => {
  let fail = false;
  await page.route('**/api/listings/top**', route => fail
    ? route.fulfill({ status: 500, json: { error: 'Database error' } })
    : route.fulfill({ json: { nextOffset: 1, inventoryTotal: null, listings: [
      { _id: 'home', title: 'Flat by the park', image_url: '/vienna-small.webp', price_total: 375000, bezirk: '1020' }] } }));
  await page.goto('/dashboard?district=1020');
  await expect(page.getByRole('button', { name: 'Load more listings · 1 shown' })).toBeVisible();
  await expect(page.getByTestId('recent-listings')).toHaveCount(0);
  fail = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  const recent = page.getByTestId('recent-listings');
  await expect(recent).toContainText('may not match your current filters');
  await expect(recent.locator('.listing-card')).toHaveCount(1);
  fail = false;
  await page.getByRole('button', { name: 'Retry loading listings' }).click();
  await expect(recent).toHaveCount(0);
  await expect(page.locator('.listing-card')).toHaveCount(1);
});

test('a permission error is shown immediately without retrying', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/listings/top**', route => {
    attempts++;
    return route.fulfill({ status: 403, json: { error: 'Forbidden' } });
  });
  await page.goto('/dashboard?sort=score_desc');
  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  expect(attempts).toBe(1);
});

test('a connection drop retries the current search and stops after the second failure', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/listings/top**', route => {
    attempts++;
    return route.abort('connectionreset');
  });
  await page.goto('/dashboard?district=1020&min_rooms=3&max_price=500000');
  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  expect(attempts).toBe(2);
  await page.unroute('**/api/listings/top**');
  await page.route('**/api/listings/top**', route => route.fulfill({ json: { listings: [] } }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByTestId('dashboard-empty')).toBeVisible();
});

test('the shortest extra walks appear until a later page has an exact match', async ({ page }) => {
  const home = (title: string, lat: number, coordinate_source = 'exact') => ({
    _id: title, title, coordinates: { lat, lon: 16.37 }, coordinate_source,
    image_url: '/vienna-small.webp', bezirk: '1020', price_total: 375000, rooms: 2, area_m2: 65,
  });
  const first = [
    home('Farther', 48.24), home('Unknown', 48.201, 'street'),
    home('Closest', 48.23), home('Farthest', 48.25), home('Second', 48.235),
  ];
  await page.route('**/api/listings/top**', route => {
    const next = new URL(route.request().url()).searchParams.has('offset');
    return route.fulfill({ json: {
      listings: next ? [home('Within reach', 48.21)] : first, nextOffset: next ? null : 100, inventoryTotal: 401,
    } });
  });

  await page.goto('/dashboard?dest_name=Stephansplatz&dest_lat=48.2&dest_lon=16.37&max_commute=40&max_price=600000&ltv=95');
  await expect(page.getByRole('heading', { name: 'No exact matches so far' })).toBeVisible();
  await expect(page.locator('.search-title')).toContainText('0 listings');
  await expect(page.getByRole('heading', { name: 'Closest matches' })).toBeVisible();
  const cards = page.locator('.listing-card');
  await expect(cards).toContainText(['Closest', 'Second', 'Farther']);
  await expect(cards.first()).toContainText('42 min walk');
  await expect(cards.first()).toContainText('95% loan');
  await page.getByRole('button', { name: 'Market overview' }).click();
  await expect(page.getByTestId('smart-insights')).toHaveCount(0);

  await page.getByRole('button', { name: 'Load more listings' }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Within reach');
  await expect(page.locator('.search-title')).toContainText('1 listing');
  await expect(page.getByTestId('smart-insights').locator('strong').first()).toHaveText('1');
  await expect(page.getByRole('heading', { name: 'Closest matches' })).toHaveCount(0);
  await expect(page).toHaveURL(/max_commute=40/);
});

test('a failed search keeps only previous homes in the newly selected districts', async ({ page }) => {
  await page.route('**/api/listings/top**', route => new URL(route.request().url()).searchParams.has('district')
    ? route.fulfill({ status: 500, json: { error: 'Database error' } })
    : route.fulfill({ json: { nextOffset: null, inventoryTotal: 3, listings: ['1020', '1030', '1100'].map(bezirk => (
      { _id: bezirk, title: 'Home in ' + bezirk, image_url: '/vienna-small.webp', price_total: 375000, bezirk })) } }));
  await page.goto('/dashboard?sort=price_asc');
  const cards = page.locator('.listing-card');
  await expect(cards).toHaveCount(3);
  // Change the search in place, as the filters do, so the previous homes stay loaded.
  for (const [districts, shown] of [['1020,1030', ['1020', '1030']], ['1100', ['1100']], ['1040', []]] as const) {
    await page.evaluate(district => history.pushState(null, '', '/dashboard?sort=price_asc&district=' + district), districts);
    await expect(page.getByTestId('dashboard-error')).toBeVisible();
    await expect(cards).toHaveCount(shown.length);
    for (const [i, district] of shown.entries()) await expect(cards.nth(i)).toContainText(district);
    await expect(page.getByTestId('recent-listings')).toHaveCount(shown.length ? 1 : 0);
  }
});

test.describe('suggested homes from the listings API', () => {
  // The home outside the search is the closest to the budget, so an unfiltered fallback would show it first.
  seedListings(() => purchases().slice(3).map((ad, i) => ({
    ...ad, bezirk: ['1010', '1020', '1030'][i], address: ['1010 Wien', '1020 Wien', '1030 Wien'][i],
    title: 'Home in ' + ['1010', '1020', '1030'][i], coordinates: null, coordinate_source: 'district',
    price_total: [260000, 280000, 290000][i],
  })));
  test('come from both selected districts and no other', async ({ page }) => {
    await page.goto('/dashboard?district=1020,1030&max_price=250000');
    await expect(page.getByRole('heading', { name: 'Closest matches' })).toBeVisible();
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(2);
    await expect(cards).toContainText(['€30,000 over budget', '€40,000 over budget']);
    await expect(cards.first()).toContainText('1020');
    await expect(cards.last()).toContainText('1030');
  });
});

test('suggested homes stay in every selected district, with a clear empty state', async ({ page }) => {
  const searches: string[] = [];
  let around = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/more-homes') around++;
  });
  await page.route('**/api/listings/top**', route => {
    searches.push(new URL(route.request().url()).searchParams.get('district') ?? 'all');
    return route.fulfill({ json: { listings: [] } });
  });
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    for (const query of ['district=1020,1030', 'district=1020,1030&max_price=500000&min_rooms=3&min_area=70&min_year=2000']) {
      searches.length = 0;
      await page.goto('/dashboard?' + query);
      const empty = page.getByTestId('dashboard-empty');
      await expect(empty.getByRole('heading')).toHaveText('No exact matches');
      await expect(empty).toContainText('No current homes match in the selected districts.');
      await expect(empty.getByRole('button', { name: 'Adjust filters' })).toBeVisible();
      // A limit can move, so that search asks for alternatives too.
      await expect.poll(() => searches.length).toBe(query.includes('max_price') ? 2 : 1);
      expect(new Set(searches)).toEqual(new Set(['1020,1030']));
      await expect(page.locator('.listing-card')).toHaveCount(0);
      await expect(page.locator('#around-vienna')).toHaveCount(0);
    }
  }
  expect(around).toBe(0);
});

test('a budget with no results shows the smallest extra cost without changing the search', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const search = '/dashboard?district=1020&max_price=300000&min_rooms=3';
  const home = { image_url: '/vienna-small.webp', rooms: 3, bezirk: '1020', area_m2: 75 };
  await page.route('**/api/listings/top**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('max_price')) return route.fulfill({ json: { listings: [] } });
    expect(params.get('district')).toBe('1020');
    expect(params.get('min_rooms')).toBe('3');
    expect(params.get('sort')).toBe('price_asc');
    return route.fulfill({ json: { listings: [
      { ...home, _id: '2', title: 'Over budget', price_total: 320000 },
      { ...home, _id: '3', title: 'Nearest price', price_total: 305000 },
    ], nextOffset: 100, inventoryTotal: 125 } });
  });
  await page.goto(search);
  await expect(page.getByRole('heading', { name: 'Closest matches' })).toBeVisible();
  await expect(page.locator('.search-title')).toContainText('0 listings');
  await expect(page.locator('.listing-card')).toContainText(['€5,000 over budget', '€20,000 over budget']);
  await expect(page.getByLabel('Max price (€)')).toHaveValue('300000');
  await expect(page).toHaveURL(search);
  await expect(page.getByRole('button', { name: 'Load more listings' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Adjust filters' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('loading more keeps delayed alternatives alongside homes above the down payment limit', async ({ page }) => {
  const ad = { image_url: '/vienna-small.webp', bezirk: '1020', price_total: 375000, area_m2: 65 };
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/listings/top**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('min_score')) {
      await delayed;
      return route.fulfill({ json: { listings: [{ ...ad, _id: '1', title: 'Lower score', score: 79 }] } });
    }
    const next = params.has('offset');
    return route.fulfill({ json: {
      listings: next ? [{ ...ad, _id: '2', title: 'More cash', score: 85, estimated_down_pct: 40 }] : [],
      nextOffset: next ? null : 100, inventoryTotal: 104,
    } });
  });
  await page.goto('/dashboard?district=1020&min_score=80&ltv=auto');
  await page.getByRole('button', { name: 'Load more listings' }).click();
  await expect(page.getByRole('heading', { name: 'No exact matches', exact: true })).toBeVisible();
  release();
  await expect(page.locator('.listing-card')).toContainText(['Score 79 instead of 80', '40% down']);
  await expect(page.locator('.search-title')).toContainText('0 listings');
});
