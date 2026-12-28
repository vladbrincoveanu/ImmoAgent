import { type Db, ObjectId } from 'mongodb';
import { builderOfferStages, coopBaseQuery } from './coop-query';
import { landingPage } from './default-tab-cache';
import { landingSale, saleQuery, shownTerms } from './landing-sale';
import { COLLECTIONS } from './listing-queries';

const priced = { price_total: { $gt: 0 }, own_funds: { $gte: 0 }, rooms: { $gt: 0 }, area_m2: { $gt: 0 } };

type Details = Awaited<ReturnType<typeof load>>;

// A failed query leaves its section empty. Show the rest, but never cache it.
class Incomplete extends Error {
  constructor(readonly details: Details) { super('A homepage query failed'); }
}

async function load(db: Db) {
  let failed = false;
  const listings = db.collection(COLLECTIONS.LISTINGS);
  // Visitors on this server share the read, so a stalled connection must not hold it open.
  const signal = AbortSignal.timeout(10_000);
  const or = <T>(empty: T) => (error: unknown) => {
    failed = true;
    console.error('[/] A homepage query failed', error);
    return empty;
  };
  const [example, rows, scan] = await Promise.all([
    landingSale(listings, signal, or([])),
    listings.aggregate([...builderOfferStages(), { $match: priced },
      { $sort: { processed_at: -1, _id: -1 } }, { $limit: 24 },
      { $project: { bezirk: 1, price_total: 1, own_funds: 1, rooms: 1, area_m2: 1, bautraeger: 1, terms: shownTerms } },
    ], { signal }).toArray().catch(or([])),
    db.collection('scan_runs').find({ ok: true, finished_at: { $type: 'date' } },
      { sort: { finished_at: -1 }, limit: 1, projection: { _id: 0, finished_at: 1 }, signal })
      .next().catch(or(null)),
  ]);
  const offers = rows.filter(row => /^1(0[1-9]|1\d|2[0-3])0$/.test(row.bezirk)
    && /^[a-f0-9]{24}$/.test(String(row._id))
    && [row.price_total, row.own_funds, row.rooms, row.area_m2].every(Number.isFinite));
  const flats = offers.map(row => ({ postcode: String(row.bezirk), rent: row.price_total, funds: row.own_funds,
    rooms: row.rooms, area: row.area_m2, id: String(row._id),
    provider: typeof row.bautraeger === 'string' ? row.bautraeger.trim() : '' }));
  const terms: Record<string, string> = Object.fromEntries(offers.map(row => [String(row._id), row.terms]));
  if (example) terms[example.home.sale.id] = example.terms;
  // The cache stores JSON, so keep the scan time as a number.
  const details = { flats, home: example?.home, terms, updated: (scan?.finished_at as Date | undefined)?.getTime() };
  if (failed) throw new Incomplete(details);
  return details;
}

// The scrapers cannot clear this cache. Check every home in it on each visit,
// so one that was withdrawn, reserved, let or repriced never appears.
async function unchanged(db: Db, { terms }: Details) {
  const ids = Object.keys(terms);
  if (!ids.length) return true;
  const rows = await db.collection(COLLECTIONS.LISTINGS).aggregate([
    { $match: { _id: { $in: ids.map(id => new ObjectId(id)) }, $or: [saleQuery(), { $and: [coopBaseQuery(), priced] }] } },
    { $project: { terms: shownTerms } },
  ], { signal: AbortSignal.timeout(10_000) }).toArray().catch(() => []);
  return rows.length === ids.length && rows.every(row => terms[String(row._id)] === row.terms);
}

export async function landingDetails(db: Db): Promise<Details> {
  try {
    // If a cached home changed, read again and replace the cached result.
    for (const options of [undefined, { revalidate: 1, maxAgeMs: 0 }]) {
      const started = Date.now();
      let own = false;
      const { page, loadedAt } = await landingPage.read('details', () => { own = true; return load(db); }, options);
      // Only a result this visit just read needs no check.
      if ((own && loadedAt >= started) || await unchanged(db, page)) return page;
    }
    return await load(db);
  } catch (error) {
    if (error instanceof Incomplete) return error.details;
    throw error;
  }
}

// The home page that visitors share at the edge renews itself every minute, so it reads directly.
// A failed query must not replace the last good page. A build has no page to keep.
export async function sharedDetails(db: Db): Promise<Details> {
  try {
    return await load(db);
  } catch (error) {
    if (error instanceof Incomplete && process.env.NEXT_PHASE === 'phase-production-build') return error.details;
    throw error;
  }
}
