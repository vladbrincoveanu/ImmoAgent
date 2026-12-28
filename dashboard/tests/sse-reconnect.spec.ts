import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

/** The map page opens an EventSource against /api/listings/stream. When the
 * deployment cannot serve change streams (a standalone mongod has no oplog) the
 * server used to just close the stream, and the client retried every 5s for as
 * long as the tab stayed open. These tests pin the connection down in both
 * directions: the server must announce the terminal condition, and the client
 * must stop asking.
 *
 * The request-count bound holds on either deployment: on a replica set the
 * single connection stays open, on a standalone it is closed once and not
 * retried. */
test.describe('SSE listings stream', () => {
  async function openAndCount(page: import('@playwright/test').Page) {
    await page.clock.install();
    const connects: string[] = [];
    page.on('request', req => { if (req.url().includes('/api/listings/stream')) connects.push(req.url()); });
    // Not networkidle: an open stream is never idle.
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.leaflet-container').first()).toBeVisible();
    await expect.poll(() => connects.length).toBeGreaterThan(0);
    return connects;
  }

  test('does not reconnect in a loop on /dashboard/map', async ({ page }) => {
    const connects = await openAndCount(page);
    // The old client retried at a fixed 5s, so 16s caught about 4 connects.
    await page.clock.runFor(16_000);
    expect(connects.length).toBeLessThanOrEqual(2);
  });

  test('stops for good when the server cannot serve live updates', async ({ page }) => {
    await page.route('**/api/listings/stream', route => route.fulfill({
      contentType: 'text/event-stream', body: 'data: {"type":"unsupported"}\n\n' }));
    const connects = await openAndCount(page);
    await page.clock.runFor(120_000);
    expect(connects).toHaveLength(1);
  });

  test('backs off and gives up while the stream keeps failing', async ({ page }) => {
    await page.route('**/api/listings/stream', route => route.fulfill({ status: 503 }));
    const connects = await openAndCount(page);
    await expect.poll(async () => { await page.clock.runFor(60_000); return connects.length; }).toBe(6);
    for (let i = 0; i < 3; i++) await page.clock.runFor(60_000);
    expect(connects).toHaveLength(6);
  });

  test('stream delivers a live event or a terminal unsupported notice', async ({ baseURL }) => {
    // A replica set keeps the connection open with 30-second heartbeats.
    // Read one frame directly instead of buffering the entire response.
    test.setTimeout(50000);
    const res = await fetch(new URL('/api/listings/stream', baseURL), { signal: AbortSignal.timeout(45000) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      let frame = '';
      while (!frame.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) break;
        frame += value;
      }
      expect(frame).toMatch(/unsupported|heartbeat|new_listing/);
      if (frame.includes('"type":"unsupported"')) expect((await reader.read()).done).toBe(true);
    } finally {
      await reader.cancel();
    }
  });

  test('map page still renders while live updates are unavailable', async ({ page }) => {
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });

    await expect(page.getByTestId('map-top-bar')).toBeVisible();
    await expect(page.locator('.leaflet-container').first()).toBeVisible();
  });
});
