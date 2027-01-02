import { test, expect, type Page } from '@playwright/test';

const event = (type: string) => `data: {"type":"${type}","data":{"_id":"1"}}\n\n`;

/** Opens a filtered map whose live-update stream sends these messages and closes. */
async function openMap(page: Page, ...messages: string[]) {
  await page.clock.install();
  const count = { connects: 0, live: 0 };
  await page.route('**/api/listings/map?*', route => {
    if (new URL(route.request().url()).searchParams.has('refresh')) count.live++;
    return route.fulfill({ json: { listings: [] } });
  });
  await page.route('**/api/listings/stream', route => {
    count.connects++;
    return route.fulfill({ contentType: 'text/event-stream', body: messages.map(event).join('') });
  });
  const answered = page.waitForResponse(call => call.url().endsWith('/api/listings/stream'));
  await page.goto('/dashboard/map?district=1010');
  await answered;
  return count;
}

const show = (page: Page, hidden: boolean) => page.evaluate(value => {
  Object.defineProperty(document, 'hidden', { configurable: true, value });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

/** Runs a minute at a time, so that each reconnect can answer before the next. */
async function minutes(page: Page, n: number) {
  for (let i = 0; i < n; i++) {
    await page.clock.runFor(60_000);
    await page.evaluate(() => fetch('/robots.txt').then(res => res.text()));
  }
}

test('retries a stream that only opens to report an error every five minutes, or when the tab is shown again', async ({ page }) => {
  const count = await openMap(page, 'error');
  await expect.poll(async () => { await minutes(page, 1); return count.connects; }).toBe(6);
  await minutes(page, 3);
  expect(count.connects).toBe(6);
  await minutes(page, 3);
  expect(count.connects).toBe(7);
  await show(page, true);
  await minutes(page, 1);
  expect(count.connects).toBe(7);
  await show(page, false);
  await expect.poll(() => count.connects).toBe(8);
});

test('keeps reconnecting to a stream that works between interruptions', async ({ page }) => {
  const count = await openMap(page, 'heartbeat');
  await expect.poll(async () => { await minutes(page, 1); return count.connects; }).toBeGreaterThan(6);
});

test('a hidden map waits and catches up as soon as it is shown', async ({ page }) => {
  const count = await openMap(page, 'new_listing', 'unsupported');
  await show(page, true);
  await minutes(page, 3);
  expect(count.live).toBe(0);
  // The clock does not move here: catching up must not wait for the next tick.
  await show(page, false);
  await expect.poll(() => count.live).toBe(1);
  await minutes(page, 2);
  expect(count.live).toBe(1);
});
