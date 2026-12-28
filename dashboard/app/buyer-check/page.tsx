import { ObjectId, getDb } from '@/lib/mongodb';
import { currentListingById } from '@/lib/purchase-quality';
import { buyerFacts } from '@/lib/top-listings';
import { assessmentOrAd } from '@/lib/ranked-purchases';
import { RankingNotice } from '@/components/RankingNotice';
import { financingParams } from '@/lib/financing';
import { documentRequest, reviewPrice } from '@/lib/buyer-check';
import { freeMcpQueries, pageInfo, site } from '@/lib/site';
import { Watchlist } from './Watchlist';
import { Calculator, Comparison, Pilot } from './Checks';
import styles from './buyer.module.css';

export const metadata = pageInfo('/buyer-check', 'Vienna apartment buyer check',
  'Check the full purchase price, upfront cash, tenancy and monthly costs of a Vienna apartment before you make an offer.');

export default async function BuyerCheck({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const scenario = financingParams({ get: key => typeof params[key] === 'string' ? params[key] : null });
  const id = typeof params.listing === 'string' && /^[a-f0-9]{24}$/.test(params.listing) ? params.listing : null;
  const db = getDb();
  const raw = id && db ? await currentListingById(db, new ObjectId(id)) : null;
  const assessment = db && raw && !raw.is_genossenschaft && raw.coop_kind !== 'private_transfer' ? await assessmentOrAd(db, raw) : null;
  const ad = assessment?.row;
  const listing = ad && !ad.is_genossenschaft && ad.coop_kind !== 'private_transfer'
    ? { id: String(ad._id), label: [ad.bezirk, ad.area_m2 && ad.area_m2 + ' m²', 'Ad ' + String(ad._id).slice(-6)].filter(Boolean).join(' · '), price: ad.price_total as number | null, area_m2: ad.area_m2, ...buyerFacts(ad) } : null;
  return <main className={'wrap ' + styles.page} id="top" tabIndex={-1}>
    <header>
      <a href="/dashboard">← Vienna apartments</a>
      <h1>Before you make an offer</h1>
      <p>Check what you’ll pay, when you could move in and which building costs still need an answer.</p>
    </header>
    {params.listing && !listing && <p role="alert">This sale listing is unavailable. Use figures from your own copy of the ad.</p>}
    {assessment?.pending && <RankingNotice />}
    <Calculator key={listing?.id} listing={listing} scenario={scenario} />
    <Watchlist current={assessment?.pending ? null : listing} />
    <Comparison />
    <section className={styles.row}>
      <div>
        <h2>Ask for the missing records</h2>
        <p>Use this request with the seller or agent. Check the building’s reserve balance separately from this flat’s monthly contribution.</p>
        <blockquote lang="de">{documentRequest}</blockquote>
      </div>
      <div id="assistant">
        <h2>Use your assistant</h2>
        <p>Try {freeMcpQueries} live buyer queries per network address without a key. This URL shares the <a href="/mcp#connect">MCP trial</a>. After that, <a href="/mcp#access">continue with Pro</a>. The two calculators stay free.</p>
        <code>{site}/api/mcp/buyer</code>
        <p><a href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp">Claude setup</a>
          {' · '}<a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt">ChatGPT setup</a></p>
        <blockquote>“Find flats in 1220 under €300,000 including compulsory parking. Flag unclear handover terms.”</blockquote>
        <p>Use anonymous references. Your assistant may retain messages. Keep original documents private.</p>
      </div>
    </section>
    <section className={styles.row} id="pilot">
      <div>
        <h2>Want a human review?</h2>
        <p>We’re looking for ten buyers who have viewed a Vienna flat. The proposed review costs <strong>€{reviewPrice} once per apartment</strong>, including 30 days of follow-up questions.</p>
        <p>A reviewer would check the full price, monthly bill, reserve, planned works and special payments against your documents. You’d get a one-page summary with page references, open questions and a review of the agent’s reply.</p>
        <p>We’ll confirm document coverage first. There’s no order or payment here. Please don’t send documents.</p>
      </div>
      <Pilot />
    </section>
    <section id="ranking">
      <h2>How we rank homes</h2>
      <p>We compare owner-occupier asking prices with similar flats and check walking routes, surroundings and location.
        Missing evidence stays unscored. Homes with a disclosed tenancy or leased land get no price points.
        We show one matching flat per known building and the lowest matching owner price. Newest first uses the earliest
        observation across linked ads, including price history.</p>
    </section>
  </main>;
}
