// Run against a stationary inventory. An actual update is a reason to run the check again.
// Failures name the search and load only, never listing data.
import { isDeepStrictEqual } from 'node:util';

const base = new URL('/api/listings/top', process.argv[2] || 'http://127.0.0.1:3010');
const searches = [
  { name: '€400,000 search', max_price: 400000 },
  { name: 'Family search', max_price: 500000, min_rooms: 3, min_area: 65 },
];

class CheckError extends Error {}
function check(ok, message) {
  if (!ok) throw new CheckError(message);
}

async function page({ name, ...limits }, load, extra = {}) {
  const request = new URL(base);
  request.search = new URLSearchParams({ ...limits, type: 'apartment', limit: '20', ...extra });
  try {
    const response = await fetch(request, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
    check(response.status === 200, `HTTP ${response.status}`);
    const { listings, rankingUnavailable } = await response.json();
    check(!rankingUnavailable && listings.length, 'expected a ranked page of current listings');
    for (const row of listings) {
      check(row.ranking && !row.investor_only && !row.is_auction && !row.restricted_use &&
        !row.possession.endsWith('tenancy') && !row.leasehold_disclosed, 'unranked or excluded listing');
      check(row.package_eur > 0 && row.package_eur <= limits.max_price, 'listing outside the budget');
      check(!limits.min_rooms || row.rooms >= limits.min_rooms, 'listing below the room minimum');
      check(!limits.min_area || row.area_m2 >= limits.min_area, 'listing below the area minimum');
    }
    return listings;
  } catch (error) {
    // Parser errors can quote the response.
    throw new CheckError(`${name}, ${load}: ${error instanceof CheckError ? error.message : 'request failed or response malformed'}`);
  }
}

async function run() {
  for (const search of searches) {
    let first;
    for (let i = 1; i <= 50; i++) {
      const rows = await page(search, `load ${i}`, i % 2 ? {} : { ranking: 'location' });
      const current = rows.map(r => [r._id, r.price_total, r.score, r.ubahn_walk_minutes, r.unit_count,
        r.package_eur, r.lowest_owner_price, r.price_history]);
      first ??= current;
      check(isDeepStrictEqual(current, first), `${search.name}, load ${i}: order, prices, scores, groups or walks changed`);
    }
    console.log(`${search.name}: 50 consistent responses.`, {
      cards: first.length, knownWalks: first.filter(row => row[3] != null).length,
    });
  }
  const [search] = searches;
  const newest = await page(search, 'newest-first load', { sort: 'date_desc' });
  check(newest.every((r, i) => !i || newest[i - 1].first_scraped_at >= r.first_scraped_at),
    `${search.name}, newest-first load: wrong order`);
  const close = await page(search, 'U-Bahn limit load', { max_ubahn_walk: '10' });
  check(close.every(r => r.ubahn_walk_minutes == null || r.ubahn_walk_minutes <= 10),
    `${search.name}, U-Bahn limit load: walk over 10 minutes`);
  console.log('Verified newest-first order and the U-Bahn limit.');
}

try {
  await run();
} catch (error) {
  console.error(error instanceof CheckError ? error.message : 'Check failed unexpectedly.');
  process.exitCode = 1;
}
