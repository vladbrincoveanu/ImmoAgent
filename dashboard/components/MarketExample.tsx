import { unstable_cache } from 'next/cache';
import { getDb } from '@/lib/mongodb';
import { floorAreas } from '@/lib/mcp/market';
import { districts } from '@/lib/district-names';

// After a failed query, do not send another one from this server for an hour.
let retryAfter = 0;

async function load() {
  const db = getDb();
  // A thrown error is never cached. If older rows exist, Next keeps showing them.
  if (!db) throw new Error('No database');
  if (Date.now() < retryAfter) throw new Error('The last query failed. Waiting before the next one.');
  const areas = await floorAreas({ db, sourceFilter: {} }, 400000).catch(error => {
    retryAfter = Date.now() + 3600_000;
    throw error;
  });
  return areas.map(d => ({
    name: districts[(Number(d.postcode) - 1010) / 10],
    postcode: d.postcode, area: d.median, count: d.listings,
  })).sort((a, b) => b.area - a.area).slice(0, 5);
}

// A bound function keeps the same cache key when a deployment compiles this file differently.
// Change the key by hand if the shape or meaning of the rows changes.
const sample = unstable_cache(load.bind(null), ['mcp-space-example'], { revalidate: 6 * 3600 });

export async function MarketExample() {
  const rows = await sample().catch(() => []);
  return <figure className="market-sample">
    <figcaption>Where in Vienna can I get the most space for €400,000?</figcaption>
    {rows.length ? <>
      <div className="sample-head"><span>District · listings</span><span>Median floor area</span></div>
      <ol>
        {rows.map(d => <li key={d.postcode}>
          <a href={`/dashboard?district=${d.postcode}&max_price=400000`}>
            <span>{d.name} <small>({d.count})</small></span>
            <b>{Number(d.area.toFixed(1))} m²</b>
            <span className="sample-track" aria-hidden="true"><i style={{ width: `${d.area / rows[0].area * 100}%` }} /></span>
          </a>
        </li>)}
      </ol>
      <p>Active asking prices up to €400,000. Small samples can shift the ranking. Select a district to browse.</p>
    </> : <p>Ask your AI to compare the median floor area of listings under your budget. <a className="beta-link" href="/dashboard?max_price=400000">Browse apartments up to €400,000</a></p>}
  </figure>;
}
