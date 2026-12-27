import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

/** The map opens an EventSource against /api/listings/stream. A deployment that cannot serve change
 * streams used to just close it, and the client retried every 5s for as long as the tab stayed open. */
test.describe('SSE listings stream', () => {
  const stream = '**/api/listings/stream';

  async function openAndCount(page: Page) {
    await page.clock.install();
    const connects: string[] = [];
    page.on('request', req => { if (req.url().includes('/api/listings/stream')) connects.push(req.url()); });
    // Not networkidle: an open stream is never idle.
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.leaflet-container')).toBeVisible();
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
    await page.route(stream, route => route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"unsupported"}\n\n' }));
    const connects = await openAndCount(page);
    await page.clock.runFor(120_000);
    expect(connects).toHaveLength(1);
  });

  test('backs off and gives up while the stream keeps failing', async ({ page }) => {
    await page.route(stream, route => route.fulfill({ status: 503 }));
    const connects = await openAndCount(page);
    await expect.poll(async () => { await page.clock.runFor(60_000); return connects.length; }).toBe(6);
    for (let i = 0; i < 3; i++) await page.clock.runFor(60_000);
    expect(connects).toHaveLength(6);
    // A dead stream must not take the map down with it.
    await expect(page.locator('[data-testid="map-top-bar"] [data-testid="profile-selector"]')).toBeVisible();
    await expect(page.locator('.leaflet-container')).toBeVisible();
  });

  test('stream announces a new listing by its ID alone, or that it is unsupported', async ({ baseURL }) => {
    const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
    const homes = client.db('immo').collection('listings');
    const run = randomUUID();
    // Nothing arrives, not even the headers, before the first event. Keep adding homes until the server notices one.
    const add = () => homes.insertOne({ run, url: 'https://fixture.invalid/' + randomUUID(), title: 'Private', url_is_valid: false });
    let added = add();
    const timer = setInterval(() => { added = added.then(add); }, 250);
    const abort = new AbortController();
    try {
      const res = await fetch(new URL('/api/listings/stream', baseURL), { signal: abort.signal });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let frame = '';
      while (!frame.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) break;
        frame += value;
      }
      if (frame.includes('"type":"unsupported"')) expect((await reader.read()).done).toBe(true);
      else expect(JSON.parse(frame.split('\n\n')[0].replace(/^data: /, ''))).toEqual({
        type: 'new_listing', data: { _id: expect.stringMatching(/^[a-f0-9]{24}$/) },
      });
    } finally {
      clearInterval(timer);
      abort.abort();
      await added;
      await homes.deleteMany({ run });
      await client.close();
    }
  });
});
