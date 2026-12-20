import { Suspense } from 'react';
import { BetaOffer } from '@/components/BetaOffer';
import { McpConnect } from '@/components/McpConnect';
import { MarketExample } from '@/components/MarketExample';
import { getDb } from '@/lib/mongodb';
import { FREE_MCP_RESULTS, MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { cookies } from 'next/headers';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { enabled } from '@/lib/shortlist/config';
import { pageInfo, proName, site } from '@/lib/site';
import './mcp.css';

export const dynamic = 'force-dynamic';
export const metadata = pageInfo('/mcp', 'Vienna co-op alerts & real estate MCP pricing',
  `Search current Vienna co-ops for free with your AI assistant. Compare rent and upfront costs. Get email or Telegram alerts and market reports with ${proName}.`);

export default async function MCPPage() {
  const db = getDb();
  const member = db && await membership(db, await cookies()).catch(() => null);
  const profilePro = Boolean(member?.accountId);
  const availability = !member && await offer(db);
  return <main className="wrap beta" tabIndex={-1} id="top">
    <section className="beta-pitch">
      <div>
        <h1>Co-op alerts<br />and MCP<span>.</span></h1>
        <div className="pro-benefits">
          <h2><a className="beta-link" href="#connect">{member ? 'Connect your AI assistant' : 'Try MCP for free'}</a></h2>
          <p>{!member && <>See up to {FREE_MCP_RESULTS} current co-ops for free here or in your assistant. </>}With Pro, see all matches, compare districts and track price drops.</p>
          <h2>Get new offers by email or Telegram</h2>
          <p>Choose your district, rent and upfront contribution. Set separate alerts for housing providers and private transfers.</p>
          <h2><a className="beta-link" href="/dashboard/taken">Compare Vienna’s property market</a></h2>
          <p>Track asking prices, price cuts and time online by district and agency each month.{!profilePro && ' Open Market with your MCP key or management key.'}</p>
          <h2><a className="beta-link" href="/buyer-check">Check an apartment before you buy</a></h2>
          <p>Search sale ads and check purchase costs free on the web or through Claude and ChatGPT.</p>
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
    <McpConnect member={Boolean(member)} profilePro={profilePro} />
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
          <code>{'{"category":"data","message":"The listing shows the wrong monthly rent."}'}</code>
          <p>You can send five different messages per UTC hour. Retrying the same message during that hour counts once.</p>
        </details>
        <details>
          <summary>What stays free?</summary>
          <p><a className="beta-link" href="/dashboard">Browse listings</a>, use the map, compare apartments and save searches. Connect your assistant for free to <a className="beta-link" href="#connect">search co-ops</a> or <a className="beta-link" href="/buyer-check#assistant">check homes for sale</a>.</p>
        </details>
        <p className="mt-6">Questions? <a className="beta-link" href="/legal#contact">Contact us</a></p>
      </div>
      <Suspense fallback={<div className="market-sample">Comparing districts…</div>}><MarketExample /></Suspense>
    </section>
  </main>;
}
