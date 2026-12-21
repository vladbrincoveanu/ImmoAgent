import { privateTransfers } from '@/lib/default-tab-cache';
import { listingLocation } from '@/lib/listing-location';
import { surroundings } from '@/lib/nearby-places';
import { validateDistrict } from '@/lib/validators';
import { pageInfo } from '@/lib/site';
import { getDb } from '@/lib/mongodb';
import { Document } from 'mongodb';
import { coopOffers, coopSort } from '@/lib/coop-sort';
import { privateTransferRent, upfrontContribution } from '@/lib/coop-query';
import { comparableLabel, estimateLabel, originalShareLabel } from '@/lib/contribution';
import { lastChecked, moveInCosts } from '@/lib/move-in-costs';
import { detailPhotos } from '@/lib/listing-photo';
import { CoopSearch } from '@/components/CoopSearch';
import { CoopResults, type CoopRow } from '@/components/CoopResults';
import '../coop.css';

// Render searches per request. Only the default feed shares a short-lived result.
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
  const query: Document = {};
  if (bezirk) query.bezirk = bezirk;
  if (q) {
    // Across title, address AND the ad body. Body matters most here: "Nachmieter
    // gesucht" or "Ablöse VB" is usually buried in the description, not the title,
    // so a title-only search would miss most of the feed.
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    query.$or = [{ title: rx }, { address: rx }, { description: rx }];
  }
  return query;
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
      const load = async () => {
        const offers = await coopOffers(collection, buildQuery(q, bezirk), sort, true);
        const rows = offers.docs.map((d): CoopRow => ({
          id: String(d._id),
          url: d.url as string,
          title: (d.title as string) ?? null,
          address: (d.address as string) ?? null,
          bezirk: (d.bezirk as string) ?? null,
          rooms: (d.rooms as number) ?? null,
          area_m2: (d.area_m2 as number) ?? null,
          price_total: privateTransferRent(d),
          own_funds: upfrontContribution(d.own_funds),
          estimatedFunds: estimateLabel(d.contribution_estimate_eur),
          originalFunds: originalShareLabel(d.original_contribution_eur),
          comparableFunds: comparableLabel(d),
          extraCosts: moveInCosts(d).extra,
          checked: lastChecked(d)?.date,
          image_url: detailPhotos(d)[0] ?? null,
          ...surroundings(listingLocation(d)),
        }));
        return { rows, counts: offers.counts };
      };
      const result = Object.keys(sp).length ? await load() : (await privateTransfers.read('newest', load)).page;
      rows = result.rows;
      counts = result.counts;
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
