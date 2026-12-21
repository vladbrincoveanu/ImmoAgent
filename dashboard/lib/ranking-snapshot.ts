import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db, Document } from 'mongodb';
import { unstable_cache } from 'next/cache';
import { DISTRICT_CENTROIDS } from './district-centroids';
import type { PriceContext } from './price-check';
import { purchaseScorer } from './purchase-ranking';

// One district's current homes, with every score that does not depend on the buyer.
// Homes only compare within their district, so each one can be loaded and refreshed alone.
export type Market = { rows: Document[]; scores: { base: number; graetzl: number | null }[]; prices: PriceContext };
type Load = (db: Db, district: string, signal: AbortSignal) => Promise<Pick<Market, 'rows' | 'prices'>>;

// Homes without a readable district still belong in a citywide search.
export const UNKNOWN_DISTRICT = 'unknown';
export const districts = [...Object.keys(DISTRICT_CENTROIDS), UNKNOWN_DISTRICT];

async function build(db: Db, district: string, load: Load, signal: AbortSignal): Promise<Market> {
  const { rows, prices } = await load(db, district, signal);
  const score = purchaseScorer(rows);
  const scores = rows.map(row => {
    const { earned, fixed, preference, graetzlId } = score(row);
    return { base: earned + fixed - (preference ?? 0), graetzl: graetzlId };
  });
  return { rows, scores, prices };
}

class NotPrepared extends Error {}

// Each two-hourly warm-up writes a new entry, so an unfinished one leaves the last market in place.
// Entries outlive the oldest one a search accepts. An expired entry would make searches reload it.
const period = 2 * 3600;
const accepted = 4;
const currentPeriod = () => Math.floor(Date.now() / 1000 / period);
const entry = (district: string, number: number, load: () => Promise<string>) =>
  // Next adds the callback's source to the key. A bound function's source never changes,
  // so the market survives a deployment that compiles this file differently.
  unstable_cache(load.bind(null), ['ranking-market', district, String(number)], { revalidate: 2 * accepted * period })();

// Production MongoDB limits each connection to about 100 KB/s. A search cannot download
// the market itself, so without a prepared one it uses the standard order at once.
export async function rankingMarket(db: Db, district: string, load: Load, signal: AbortSignal): Promise<Market | undefined> {
  // Only the hosted site has a warm-up. Elsewhere read the market live.
  if (!process.env.VERCEL) return build(db, district, load, signal);
  const newest = currentPeriod();
  for (let age = 0; age < accepted; age++) {
    try {
      const market = await entry(district, newest - age, async () => { throw new NotPrepared(); });
      return JSON.parse(gunzipSync(Buffer.from(market, 'base64')).toString());
    } catch (error) {
      if (!(error instanceof NotPrepared)) throw error;
    }
  }
}

export async function warmRankingMarkets(db: Db, load: Load) {
  const signal = AbortSignal.timeout(50_000);
  const number = currentPeriod();
  // Large districts exceed Next's 2 MB limit per entry uncompressed. A retry only loads missing districts.
  await Promise.all(districts.map(district => entry(district, number, async () =>
    gzipSync(JSON.stringify(await build(db, district, load, signal)), { level: 1 }).toString('base64'))));
}
