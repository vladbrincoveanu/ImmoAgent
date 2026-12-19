import { unstable_cache } from 'next/cache';
import { getDb } from '@/lib/mongodb';
import { compare } from '@/lib/mcp/market';
import { districts } from '@/lib/district-names';

const sample = unstable_cache(async () => {
  const db = getDb();
  if (!db) return [];
  const result = await compare({ db, sourceFilter: {} }, { max_price_eur: 400000 }, true);
  return result.districts.map(d => ({
    name: districts[(Number(d.postcode) - 1010) / 10],
    postcode: d.postcode, area: d.area_m2.median ?? 0, count: d.listings,
  })).sort((a, b) => b.area - a.area).slice(0, 5);
}, ['mcp-space-example'], { revalidate: 900 });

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
