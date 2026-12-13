import { Suspense } from 'react';
import { BetaOffer } from '@/components/BetaOffer';
import { MarketExample } from '@/components/MarketExample';
import { getDb } from '@/lib/mongodb';
import { offer } from '@/lib/mcp/billing';
import { capacity, contact, monthlyEuro, pageInfo, site } from '@/lib/site';
import './mcp.css';

export const dynamic = 'force-dynamic';
export const metadata = pageInfo('/mcp', 'Vienna real estate MCP server & pricing',
  'Compare Vienna apartment prices, price cuts and co-op costs in your AI client. Free property search and a €19/month MCP beta with 50 spots.');

export default async function MCPPage() {
  const availability = await offer(getDb());
  return <main className="wrap beta" tabIndex={-1} id="top">
    <section className="beta-pitch">
      <div>
        <h1>Vienna property data for your AI<span>.</span></h1>
        <p className="beta-copy">Connect your AI assistant to ImmoScouter via MCP. Compare asking prices, find price cuts and check co-op costs across all 23 districts.</p>
        <BetaOffer {...availability} />
      </div>
      <Suspense fallback={<div className="market-sample">Comparing districts…</div>}><MarketExample /></Suspense>
    </section>
    <section className="beta-guide">
      <h2>What you can ask</h2>
      <div>
        <dl>
          <dt>Which listings have a verified location?</dt>
          <dd>Find homes by budget and district. Get listing links and coordinates where the advertised house number matches a single entrance in Vienna’s register.</dd>
          <dt>Which homes fit my upfront cash budget?</dt>
          <dd>Model a loan of up to 100% of the asking price. Set your interest rate and purchase costs to compare cash needed and monthly payments.</dd>
          <dt>Is €390,000 typical for 65 m² in Leopoldstadt?</dt>
          <dd>Compare the asking price per square metre with nearby listings in the same district within 15% of that size.</dd>
          <dt>Which apartments near the U-Bahn dropped in price?</dt>
          <dd>Filter by walking time, budget and rooms. Rank reductions against each apartment’s previous asking price.</dd>
          <dt>How long do flats in Meidling stay on the market?</dt>
          <dd>Track monthly changes in listing duration and final asking prices for ads marked taken.</dd>
          <dt>How much cash do I need for a co-op?</dt>
          <dd>Compare monthly rent and upfront contributions separately for builder listings and private transfers.</dd>
          <dt>Can I report an incorrect listing?</dt>
          <dd>Ask your assistant to send feedback to ImmoScouter. Include the listing link and what looks wrong. Add your email if you want a reply.</dd>
        </dl>
        <p>Results use advertised prices. Sample sizes accompany the estimates. Completed sales are outside this dataset.</p>
      </div>
    </section>
    <section className="beta-guide">
      <h2>Free search or MCP?</h2>
      <div>
        <h3>Free web app</h3>
        <p>Browse listings, explore the map, compare flats and set alerts. Save as many searches as you like. <a className="beta-link" href="/dashboard">Browse free</a></p>
        <h3>MCP beta · €{monthlyEuro} per month</h3>
        <p>The first {capacity} paid members get read-only access to all six analysis tools before general release. Bring an AI client that supports remote MCP and a custom authorization header.</p>
        <p><a className="beta-link" href="#access">{availability.checkout && availability.remaining ? 'Get beta access' : 'Join the waitlist'}</a></p>
      </div>
    </section>
    <section className="beta-guide">
      <h2>Connect your assistant</h2>
      <div>
        <p>After payment, claim your keys in the same browser. Keep the management key separate. Add a Streamable HTTP server to your MCP client and configure the endpoint and header below.</p>
        <code>{site}/api/mcp</code>
        <code>Authorization: Bearer YOUR_MCP_KEY</code>
        <p>Keep the key in your client’s secret settings. You can <a className="beta-link" href="/mcp/account">manage billing or replace a key</a> at any time.</p>
        <p>Questions? <a className="beta-link" href={`mailto:${contact}?subject=ImmoScouter%20MCP%20beta`}>{contact}</a></p>
      </div>
    </section>
  </main>;
}
