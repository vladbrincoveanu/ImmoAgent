import { test, expect } from '@playwright/test';
import { seedListings, purchases } from './listings-fixture';

seedListings(() => purchases().map((row, i) => ({ ...row, scores_version: 2,
  scores: { default: 98 - i, owner_occupier: 70 + i, retiree: 100 }, score: 99 })));

for (const profile of ['owner_occupier', 'urban_professional', 'retiree', 'garbage']) {
  test('legacy links keep the same results for ' + profile, async ({ request }) => {
    const search = '?district=1020&sort=score_desc';
    const load = async (feed: string, extra = '') => {
      const result = await request.get('/api/listings/' + feed + search + extra);
      expect(result.ok()).toBe(true);
      return (await result.json()).listings.map((row: { _id: string; score: number | null }) => [row._id, row.score]);
    };
    const original = await load('top');
    expect(original).toHaveLength(3);
    expect(original[0][1]).toEqual(expect.any(Number));
    expect(original[2][1]).toBeNull();
    const legacy = '&profile=' + profile;
    for (const feed of ['top', 'map']) {
      expect(await load(feed, legacy)).toEqual(original);
      expect(await load(feed, legacy + '&min_score=95&focus=' + original[0][0])).toEqual([]);
    }
    const detail = await request.get('/api/listings/' + original[0][0] + '?profile=' + profile);
    expect((await detail.json()).score).toBe(original[0][1]);
    const stats = await (await request.get('/api/insights' + search + legacy)).json();
    const scores = original.map((row: [string, number]) => row[1]).filter(Number.isFinite);
    const mean = scores.reduce((sum: number, score: number) => sum + score, 0) / scores.length;
    expect(stats).toMatchObject({ total: 3, avg_score: Math.round(mean * 10) / 10 });
  });
}

test('buyer filters on an old link survive a reload and the direct listing link', async ({ page }) => {
  await page.goto('/dashboard?district=1020&profile=owner_occupier&ltv=75&max_ubahn_walk=10');
  const first = page.locator('.listing-card').first();
  await expect(first).toContainText('Score');
  const href = await first.getByRole('link').first().getAttribute('href');
  expect(href).toContain('district=1020');
  expect(href).toContain('ltv=75');
  await page.reload();
  await page.goto(href!);
  const back = page.getByRole('link', { name: 'Back to Dashboard' });
  await expect(back).toHaveAttribute('href', /max_ubahn_walk=10/);
  await back.click();
  await expect(page).toHaveURL(/district=1020/);
  await expect(page.getByLabel('Buyer profile')).toHaveCount(0);
});
