// Run against a stationary inventory. An actual update is a reason to run the check again.
import assert from 'node:assert/strict';
const url = new URL('/api/listings/top', process.argv[2] || 'http://127.0.0.1:3010');
url.search = new URLSearchParams({ max_price: '400000', type: 'apartment', limit: '20' });
async function page(extra = {}) {
  const request = new URL(url);
  for (const [key, value] of Object.entries(extra)) request.searchParams.set(key, value);
  const response = await fetch(request, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200);
  const { listings, rankingUnavailable } = await response.json();
  assert.ok(!rankingUnavailable && listings.length, 'Expected a ranked page of current listings');
  for (const row of listings) {
    assert.ok(row.ranking && !row.investor_only && !row.is_auction && !row.restricted_use);
    assert.ok(!row.possession.endsWith('tenancy') && !row.leasehold_disclosed);
    assert.ok(row.package_eur > 0 && row.package_eur <= 400000);
  }
  return listings;
}

let first;
for (let i = 0; i < 50; i++) {
  const rows = await page(i % 2 ? { ranking: 'location' } : {});
  const current = rows.map(r => [r._id, r.price_total, r.score, r.ubahn_walk_minutes, r.unit_count]);
  if (first) assert.deepEqual(current, first, 'Prices, scores, groups or walks changed on load ' + (i + 1));
  first = current;
}
const newest = await page({ sort: 'date_desc' });
assert.ok(newest.every((r, i) => !i || newest[i - 1].first_scraped_at >= r.first_scraped_at));
const close = await page({ max_ubahn_walk: '10' });
assert.ok(close.every(r => r.ubahn_walk_minutes == null || r.ubahn_walk_minutes <= 10));
console.log('50 consistent responses. Verified newest-first order and the U-Bahn limit.', {
  cards: first.length, knownWalks: first.filter(row => row[3] != null).length,
});
