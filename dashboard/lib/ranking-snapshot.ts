import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db, Document } from 'mongodb';
import { rankingMarkets } from './default-tab-cache';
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

const refreshSeconds = 60;
const maxAgeSeconds = 6 * 3600;

async function read(db: Db, district: string, load: Load, seconds: number): Promise<Market> {
  const { page } = await rankingMarkets.read('ranking:' + district, async () =>
    // Simultaneous searches share this load, so one search's deadline must not cancel it.
    // Large districts exceed Next's 2 MB limit per entry uncompressed.
    gzipSync(JSON.stringify(await build(db, district, load, AbortSignal.timeout(50_000))), { level: 1 }).toString('base64'),
  { revalidate: seconds, maxAgeMs: seconds * 1000 });
  return JSON.parse(gunzipSync(Buffer.from(page, 'base64')).toString());
}

// Production MongoDB limits each connection to about 100 KB/s. A search cannot
// download the market itself, so the scheduled warm-up does it every two hours.
export function rankingMarket(db: Db, district: string, load: Load, signal: AbortSignal): Promise<Market> {
  // Only the hosted site has a warm-up. Elsewhere read the market live.
  return process.env.VERCEL ? read(db, district, load, maxAgeSeconds) : build(db, district, load, signal);
}

export async function warmRankingMarkets(db: Db, load: Load) {
  await Promise.all(districts.map(district => read(db, district, load, refreshSeconds)));
}
