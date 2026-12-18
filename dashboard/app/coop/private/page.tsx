import { listingLocation } from '@/lib/listing-location';
import { surroundings } from '@/lib/nearby-places';
import { validateDistrict } from '@/lib/validators';
import { pageInfo } from '@/lib/site';
import { getDb } from '@/lib/mongodb';
import { Document } from 'mongodb';
import { coopOffers, coopSort } from '@/lib/coop-sort';
import { privateCoopQuery, privateTransferRent, upfrontContribution } from '@/lib/coop-query';
import { listingPhoto, PHOTO_QUERY } from '@/lib/listing-photo';
import { CoopSearch } from '@/components/CoopSearch';
import { CoopResults, type CoopRow } from '@/components/CoopResults';
import '../coop.css';

// Always fresh: these are first-come-first-served ads polled by an external
// minutely trigger, and a cached page here is worse than no page. End-to-end
// notification latency is typically 2–3 minutes because GitHub runner startup
// and delivery are on the critical path.
export const dynamic = 'force-dynamic';

export const metadata = pageInfo('/coop/private', 'Private co-op transfers in Vienna', 'Explore Vienna co-op handovers from outgoing tenants by district, monthly rent and upfront costs.');

const Q_MAX_LEN = 80;

/** User input is interpolated into a Mongo `$regex`, so every metacharacter has
 * to be neutralised first — unescaped, `(a+)+$` is catastrophic backtracking
 * against every row the base query admits. Same guard as /coop. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildQuery(q: string, bezirk: string): Document {
  const and: Document[] = [privateCoopQuery(), PHOTO_QUERY];
  if (bezirk) and.push({ bezirk });
  if (q) {
    // Across title, address AND the ad body. Body matters most here: "Nachmieter
    // gesucht" or "Ablöse VB" is usually buried in the description, not the title,
    // so a title-only search would miss most of the feed.
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    and.push({ $or: [{ title: rx }, { address: rx }, { description: rx }] });
  }
  return { $and: and };
}

export default async function PrivateCoopPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const first = (v: string | string[] | undefined): string =>
    (Array.isArray(v) ? v[0] : v) ?? '';
  const q = first(sp.q).slice(0, Q_MAX_LEN);
  const bezirk = validateDistrict(first(sp.bezirk)) ?? '';

  const sort = coopSort(first(sp.sort), true);
  const db = getDb();
  let counts: Record<string, number> = {};
  let rows: CoopRow[] = [];
  let dbDown = false;

  if (!db) {
    dbDown = true;
  } else {
    try {
      const collection = db.collection('listings');
      const query = buildQuery(q, bezirk);
      const offers = await coopOffers(collection, query, sort, true);
      counts = offers.counts;
      rows = offers.docs.map((d) => ({
        url: d.url as string,
        title: (d.title as string) ?? null,
        address: (d.address as string) ?? null,
        bezirk: (d.bezirk as string) ?? null,
        rooms: (d.rooms as number) ?? null,
        area_m2: (d.area_m2 as number) ?? null,
        price_total: privateTransferRent(d),
        own_funds: upfrontContribution(d.own_funds),
        image_url: listingPhoto(d),
        ...surroundings(listingLocation(d)),
      }));
    } catch (err) {
      console.error('[/coop/private]', err);
      dbDown = true;
    }
  }

  return (
    <main id="top" tabIndex={-1} className="wrap coop" data-testid="coop-private-page">
      <CoopSearch transfers sort={sort} q={q} bezirk={bezirk} maxLength={Q_MAX_LEN} />
      <CoopResults transfers sort={sort} district={bezirk} districtCounts={counts} rows={rows} dbUp={!dbDown} />
    </main>
  );
}
