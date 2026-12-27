import { Suspense } from 'react';
import { BetaOffer } from '@/components/BetaOffer';
import { McpConnect } from '@/components/McpConnect';
import { MarketExample } from '@/components/MarketExample';
import { getDb } from '@/lib/mongodb';
import { remainingQueries } from '@/lib/mcp/trial';
import { MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { cookies, headers } from 'next/headers';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { enabled } from '@/lib/shortlist/config';
import { freeListings, freeMcpQueries, pageInfo, proName, site } from '@/lib/site';
import './mcp.css';

export const dynamic = 'force-dynamic';
export const metadata = pageInfo('/mcp', 'Vienna apartments for sale & real estate MCP pricing',
  `Search Vienna apartments for sale and compare prices, price cuts and district trends with your AI assistant. Try ${freeMcpQueries} buyer queries free, then continue with ${proName}.`);

export default async function MCPPage() {
  const db = getDb();
  const member = db && await membership(db, await cookies()).catch(() => null);
  const profilePro = Boolean(member?.accountId);
  const [availability, initialRemaining] = await Promise.all([
    !member && offer(db), db && remainingQueries(db, await headers()).catch(() => null),
  ]);
  return <main className="wrap beta" tabIndex={-1} id="top">
    <section className="beta-pitch">
      <div>
        <h1>Vienna homes for sale with MCP<span>.</span></h1>
        <div className="pro-benefits">
          <h2><a className="beta-link" href="#connect">{member ? 'Connect your AI assistant' : 'Try MCP for free'}</a></h2>
          <p>{!member && <>Start with {freeMcpQueries} free queries, then continue with Pro. </>}Search live listings, check price changes and see what similar apartments cost.</p>
          <h2><a className="beta-link" href="/dashboard/taken">Compare Vienna’s property market</a></h2>
          <p>Track asking prices, price cuts and time online by district and agency each month.{!profilePro && <> Already have Pro? <a className="beta-link" href="/mcp/account#market">Open Market with your key</a>.</>}</p>
          <h2><a className="beta-link" href="/buyer-check">Check an apartment before you buy</a></h2>
          <p>Check required parking, estimated upfront cash, tenancy terms and nearby transit before arranging a viewing.</p>
          <h2>Also included with Pro</h2>
          <p>Get co-op alerts on Telegram and save up to {MAX_SAVED_ALERTS} searches. <a className="beta-link" href="/alerts">One search by email is free</a> without Pro.</p>
          {enabled() && <>
            <h2><a className="beta-link" href="/shortlist">Try a free shortlist preview →</a></h2>
            <p>Open the first three matches for free. All additional homes cost €4.99 together in test mode and are included with active Pro.</p>
          </>}
        </div>
      </div>
      <div className="pro-plan">
        {availability ? <>
          <h2>{proName}</h2>
          <BetaOffer {...availability} />
          <p className="member-links"><a href="/alerts">My alerts</a><a href="/mcp/account">Keys &amp; billing</a></p>
        </> : <>
          <h2>Pro is active</h2>
          <a className="beta-button" href="/alerts">My alerts</a>
          <p className="member-links"><a href="#connect">Connect MCP</a><a href="/mcp/account">{profilePro ? 'MCP key' : 'Keys & billing'}</a></p>
        </>}
      </div>
    </section>
    <McpConnect member={Boolean(member)} profilePro={profilePro} initialRemaining={initialRemaining} />
    <section className="beta-guide">
      <div>
        <h2>Using Pro</h2>
        <details>
          <summary>How do I set up alerts?</summary>
          <p>{!profilePro && 'Save your management key in the checkout browser. '}In <a className="beta-link" href="/alerts">My alerts</a>, choose a feed and delivery channel. Confirm your email if you use it. You can keep up to {MAX_SAVED_ALERTS} alerts and sign in on another device with {profilePro ? 'Google' : 'your management key'}.</p>
        </details>
        <details>
          <summary>How do I send feedback?</summary>
          <p>Ask your assistant to use <strong>send_feedback</strong> to report a listing error, describe a bug or suggest a feature. Include an email address only if you want a reply. Leave keys and chat history out of the message.</p>
          <p>From an app, authenticate with your MCP key and send JSON to the private inbox. Only the message is required.</p>
          <code>POST {site}/api/mcp/feedback</code>
          <code>Authorization: Bearer YOUR_MCP_KEY</code>
          <code>Content-Type: application/json</code>
          <code>{'{"category":"data","message":"The listing shows the wrong asking price."}'}</code>
          <p>You can send five different messages per UTC hour. Retrying the same message during that hour counts once.</p>
        </details>
        <details>
          <summary>What stays free?</summary>
          <p>See the top {freeListings} <a className="beta-link" href="/dashboard">homes for sale</a> for every search, in the list and on the map. Get a daily email for new sale matches, browse all co-op rentals, save searches and <a className="beta-link" href="/buyer-check">check purchase costs</a> for free. Each network address gets {freeMcpQueries} MCP data queries. Connecting and using the two calculators don’t count. After that, use your Pro key on the Pro server. Pro also shows every home for sale on the website. The trial never starts a subscription.</p>
        </details>
        <p className="mt-6">Questions? <a className="beta-link" href="/legal#contact">Contact us</a></p>
      </div>
      <Suspense fallback={<div className="market-sample">Comparing districts…</div>}><MarketExample /></Suspense>
    </section>
  </main>;
}
