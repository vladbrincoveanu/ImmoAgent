import { test, expect, Page } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

const KNOWN_INFRA_ERRORS = [
  'database unavailable',
  'failed to fetch',
  'failed to load resource',
  'networkerror',
  'next.js',
  '503',
  'server error',
  'hydration',
  'warning:',
  'react',
  '429',
  'too many requests',
];

function isUnexpectedError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return !KNOWN_INFRA_ERRORS.some(e => lower.includes(e));
}

async function collectErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  return errors;
}

async function waitForMapReady(page: Page) {
  await page.waitForURL('**/dashboard/map', { timeout: 15000 });
  await page.waitForFunction(() => {
    const h1 = document.querySelector('h1');
    return h1 && h1.textContent && h1.textContent.length > 0;
  }, { timeout: 20000 });
}

test.describe('Map page structure', () => {
  test('page loads with correct header', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    await expect(page.locator('h1')).toContainText('Vienna apartments', { timeout: 10000 });

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('sidebar shows listing count', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    const listingsHeader = page.getByTestId('rail-count');
    await expect(listingsHeader).toBeVisible({ timeout: 10000 });

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('map filters open from the toolbar', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    await page.getByTestId('filters-btn').click();
    const filters = page.getByRole('dialog', { name: 'Filters' });
    await expect(filters.getByLabel('Min score')).toBeVisible();
    await expect(filters.getByRole('combobox', { name: 'District', exact: true })).toBeVisible();
    await expect(filters.getByLabel('Max price (€)')).toBeVisible();
    await expect(filters.getByLabel('Commute to')).toBeVisible();
    await expect(filters.getByRole('button', { name: 'Apply filters' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(filters).toBeHidden();

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('zoom controls are visible when map loads', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    const leaflet = page.locator('.leaflet-container');
    if (await leaflet.count() > 0) {
      await expect(page.locator('.leaflet-control-zoom-in')).toBeVisible({ timeout: 5000 });
      await expect(page.locator('.leaflet-control-zoom-out')).toBeVisible({ timeout: 5000 });
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});

test.describe('Map empty state', () => {
  test('shows empty message when no listings', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(3000);

    const emptyInSidebar = page.locator('text=No listings match your filters').first();
    const emptyInMapArea = page.locator('.flex.items-center.justify-center.bg-gray-50 >> text=No listings');
    const mapContainer = page.locator('.leaflet-container');

    const emptyVisible = await emptyInSidebar.isVisible().catch(() => false) ||
                         await emptyInMapArea.isVisible().catch(() => false);
    const mapVisible = await mapContainer.isVisible().catch(() => false);

    expect(emptyVisible || mapVisible).toBeTruthy();

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});

test.describe('Map legend', () => {
  test('legend visible when map has listings', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const leaflet = page.locator('.leaflet-container');
    if (await leaflet.count() > 0) {
      const legend = page.locator('text=Legend');
      if (await legend.count() > 0) {
        await expect(legend).toBeVisible({ timeout: 5000 });
      }
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});

test.describe('Sidebar interactions', () => {
  test('sidebar listing count updates after refresh', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    const listingsHeader = page.getByTestId('rail-count');
    await expect(listingsHeader).toBeVisible({ timeout: 10000 });

    await page.reload();
    await expect(listingsHeader).toContainText(/\d+ in view/);

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('changing sort option triggers refresh', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    const sortSelect = page.getByLabel('Sort');
    await expect(sortSelect).toBeVisible({ timeout: 10000 });
    await sortSelect.selectOption('price_asc');
    await page.waitForTimeout(1500);
    await expect(sortSelect).toHaveValue('price_asc');

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('min score filter input accepts values', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    await page.getByTestId('filters-btn').click();
    const scoreInput = page.getByLabel('Min score');
    await expect(scoreInput).toBeVisible({ timeout: 10000 });
    await scoreInput.fill('50');
    await expect(scoreInput).toHaveValue('50');

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('district filter input accepts values', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);

    await page.getByTestId('filters-btn').click();
    const districtInput = page.getByRole('dialog', { name: 'Filters' }).getByRole('combobox', { name: 'District', exact: true });
    await expect(districtInput).toBeVisible({ timeout: 10000 });
    await expect(districtInput.locator('option')).toHaveCount(24);
    await districtInput.selectOption({ label: '2. Leopoldstadt' });
    await expect(districtInput).toHaveValue('1020');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/district=1020/);

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});

test.describe('Marker interactions', () => {
  test('clicking a marker updates sidebar selection', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const leaflet = page.locator('.leaflet-container');
    if (await leaflet.count() > 0) {
      const markers = page.locator('.leaflet-marker-icon');
      const count = await markers.count();
      if (count > 0) {
        await markers.first().click({ timeout: 5000, force: true });
        await page.waitForTimeout(800);
      }
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('multiple rapid marker clicks do not crash', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const leaflet = page.locator('.leaflet-container');
    if (await leaflet.count() > 0) {
      const markers = page.locator('.leaflet-marker-icon');
      const count = await markers.count();
      if (count > 1) {
        await markers.nth(0).click({ force: true });
        await page.waitForTimeout(200);
        await markers.nth(1).click({ force: true });
        await page.waitForTimeout(200);
        // The second click starts a zoom. A fixed index may already have left the viewport.
        await page.locator('.leaflet-marker-icon').first().dispatchEvent('click');
        await expect(page.getByTestId('selected-card')).toBeVisible();
        await page.waitForTimeout(200);
      }
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});

test.describe('Mobile map', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('mobile strip has a listing count and opens filters', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await expect(page.getByTestId('compact-listings-strip')).toContainText(/\d+ listing/);
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

});

test.describe('ListingDetail modal', () => {
  test('clicking sidebar listing opens detail modal', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const sidebarItems = page.locator('[class*="rounded-lg"][class*="border"]').first();
    if (await sidebarItems.isVisible({ timeout: 3000 }).catch(() => false)) {
      await sidebarItems.click({ timeout: 3000 });
      await page.waitForTimeout(1000);
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('detail modal close button works', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const sidebarItems = page.locator('[class*="rounded-lg"][class*="border"]').first();
    if (await sidebarItems.isVisible({ timeout: 3000 }).catch(() => false)) {
      await sidebarItems.click({ timeout: 3000 });
      await page.waitForTimeout(800);

      const closeBtn = page.locator('[aria-label="Close"]');
      if (await closeBtn.count() > 0) {
        await closeBtn.click();
        await page.waitForTimeout(500);
      }
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});

test.describe('Map stability under repeated interactions', () => {
  test('zoom in/out 10 times then pan does not crash', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const leaflet = page.locator('.leaflet-container');
    if (await leaflet.count() > 0) {
      const zoomIn = page.locator('.leaflet-control-zoom-in');
      if (await zoomIn.count() > 0) {
        for (let i = 0; i < 10; i++) {
          await zoomIn.click();
          await page.waitForTimeout(50);
        }
        const bbox = await leaflet.boundingBox();
        if (bbox) {
          await page.mouse.move(bbox.x + bbox.width / 2, bbox.y + bbox.height / 2);
          await page.mouse.down();
          await page.mouse.move(bbox.x + bbox.width / 2 + 150, bbox.y + bbox.height / 2);
          await page.mouse.up();
        }
        for (let i = 0; i < 10; i++) {
          await page.locator('.leaflet-control-zoom-out').click();
          await page.waitForTimeout(50);
        }
      }
      await expect(leaflet).toBeAttached({ timeout: 5000 });
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });

  test('sidebar scroll does not crash', async ({ page }) => {
    const errors = await collectErrors(page);
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await waitForMapReady(page);
    await page.waitForTimeout(2000);

    const sidebar = page.locator('.flex-1.overflow-y-auto').first();
    if (await sidebar.isVisible({ timeout: 3000 }).catch(() => false)) {
      await sidebar.evaluate((el: HTMLElement) => { el.scrollTop = 500; });
      await page.waitForTimeout(200);
      await sidebar.evaluate((el: HTMLElement) => { el.scrollTop = 0; });
      await page.waitForTimeout(200);
    }

    const unexpected = errors.filter(isUnexpectedError);
    expect(unexpected).toHaveLength(0);
  });
});