import { expect, test, type Page } from '@playwright/test';

const first = 'a'.repeat(24);
const second = 'b'.repeat(24);
const failed = 'We could not check whether this ad is still available.';
const home = (id: string) => ({ json: { _id: id, title: 'Home ' + id[0], price_total: 300000, bezirk: '1100', area_m2: 60, rooms: 2 } });

/** Counts the lookups of each home. `answer` decides the reply to the n-th one. */
async function lookups(page: Page, answer: (id: string, n: number) => object | 'offline' | Promise<object>) {
  const count: Record<string, number> = { [first]: 0, [second]: 0 };
  // The page asks for all homes at once. A home that fails is missing from the reply.
  await page.route('**/api/listings/saved?*', async route => {
    const homes: Record<string, unknown> = {};
    for (const id of new URL(route.request().url()).searchParams.get('ids')!.split(',')) {
      const reply = await answer(id, ++count[id]) as { status?: number; json: unknown } | 'offline';
      if (reply !== 'offline' && (!reply.status || reply.status === 404)) homes[id] = reply.status ? null : reply.json;
    }
    await route.fulfill({ json: { homes } }).catch(() => {});
  });
  await page.route(/\/api\/listings\/[ab]{24}$/, async route => {
    const id = route.request().url().slice(-24);
    const reply = await answer(id, ++count[id]);
    await (reply === 'offline' ? route.abort('failed') : route.fulfill(reply as object)).catch(() => {});
  });
  return count;
}
async function openSaved(page: Page, hash = '') {
  await page.addInitScript(([a, b]) => {
    if (!localStorage.getItem('immo-buyer-list')) localStorage.setItem('immo-buyer-list',
      JSON.stringify({ saved: [a, b], hidden: [], notes: { [a]: 'Note a', [b]: 'Note b' } }));
  }, [first, second]);
  await page.goto('/dashboard/shortlist' + hash);
  return page.getByRole('article');
}
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('immo-buyer-list')!));

test('a removed ad has no retry, and a 503 is retried with the keyboard on its own card', async ({ page }) => {
  const count = await lookups(page, (id, n) => id === first ? { status: 404, json: {} } : n === 1 ? { status: 503, json: {} } : home(id));
  const cards = await openSaved(page);
  await expect(cards.nth(0)).toContainText('Ad no longer available');
  await expect(cards.nth(0).getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await expect(cards.nth(1)).toContainText(failed);
  await expect(cards.nth(1)).not.toContainText('no longer available');
  await expect(cards.nth(1).getByLabel('Private note')).toHaveValue('Note b');
  const before = { ...count };

  await cards.nth(1).getByRole('button', { name: 'Try again' }).focus();
  await page.keyboard.press('Enter');
  await expect(cards.nth(1).getByRole('link', { name: 'Home b' })).toBeVisible();
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(0)).toContainText('Ad no longer available');
  expect(count).toEqual({ [first]: before[first], [second]: before[second] + 1 });
  expect(await stored(page)).toEqual({ saved: [first, second], hidden: [], notes: { [first]: 'Note a', [second]: 'Note b' } });
});

test('a network error can be retried, and a late answer for a home taken off the list is ignored', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const count = await lookups(page, (id, n) => id === second ? home(id)
    : n < 3 ? 'offline' : held.then(() => home(id)));
  const cards = await openSaved(page);
  await expect(cards.nth(0)).toContainText(failed);
  await expect(cards.nth(1).getByRole('link', { name: 'Home b' })).toBeVisible();
  await cards.nth(0).getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => count[first]).toBe(2);
  await expect(cards.nth(0)).toContainText(failed);
  await expect(cards.nth(0).getByLabel('Private note')).toHaveValue('Note a');

  await cards.nth(0).getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => count[first]).toBe(3);
  const dropped = page.waitForEvent('requestfailed', request => request.url().endsWith(first));
  await cards.nth(0).getByRole('button', { name: 'Shortlisted' }).click();
  await dropped; // The page gives up on the lookup, so its late answer cannot reach the list.
  release();
  await expect(cards).toHaveCount(1);
  await expect(cards.getByRole('link', { name: 'Home b' })).toBeVisible();
  await expect(cards.getByLabel('Private note')).toHaveValue('Note b');
  expect(count[second]).toBe(1);
  expect((await stored(page)).saved).toEqual([second]);
});

test('a signed-out shared view retries a failed lookup without private notes', async ({ page }) => {
  await lookups(page, (id, n) => id === second && n === 1 ? { status: 503, json: {} } : home(id));
  // This browser has its own notes for the same homes. Not even the first render may show them.
  await page.addInitScript(() => new MutationObserver(changes => {
    for (const { addedNodes } of changes) for (const node of addedNodes)
      if (node instanceof Element && (node.matches('textarea') || node.querySelector('textarea'))) document.documentElement.dataset.noteShown = '1';
  }).observe(document, { childList: true, subtree: true }));
  const cards = await openSaved(page, `#${first},${second}`);
  await expect(page.getByRole('heading', { name: 'Shared shortlist' })).toBeVisible();
  await expect(cards.nth(0).getByRole('link', { name: 'Home a' })).toBeVisible();
  await expect(cards.nth(1)).toContainText(failed);
  await expect(page.getByLabel('Private note')).toHaveCount(0);
  await expect(page.getByText(/Note [ab]/)).toHaveCount(0);
  await cards.nth(1).getByRole('button', { name: 'Try again' }).click();
  await expect(cards.nth(1).getByRole('link', { name: 'Home b' })).toBeVisible();
  await expect(page.getByLabel('Private note')).toHaveCount(0);
  await expect(page.getByText(/Note [ab]/)).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-note-shown');
  expect((await stored(page)).notes).toEqual({ [first]: 'Note a', [second]: 'Note b' });
});
