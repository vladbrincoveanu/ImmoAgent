import { Suspense } from 'react';
import { BetaOffer } from '@/components/BetaOffer';
import { MarketExample } from '@/components/MarketExample';
import { getDb } from '@/lib/mongodb';
import { MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { cookies } from 'next/headers';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { enabled } from '@/lib/shortlist/config';
import { pageInfo, proName, site } from '@/lib/site';
import './mcp.css';

export const dynamic = 'force-dynamic';
export const metadata = pageInfo('/mcp', 'Vienna co-op alerts & real estate MCP pricing',
  `Get Vienna co-op alerts by email or Telegram. Connect your AI assistant to search rentals, compare costs and analyse homes for sale with ${proName}.`);

export default async function MCPPage() {
  const db = getDb();
  const member = db && await membership(db, await cookies()).catch(() => null);
  const profilePro = Boolean(member?.accountId);
  const availability = !member && await offer(db);
  return <main className="wrap beta" tabIndex={-1} id="top">
    <section className="beta-pitch">
      <div>
        <p className="font-medium text-[var(--p-action)] mb-4">{proName}</p>
        <h1>Co-op alerts<br />and MCP<span>.</span></h1>
        <div className="pro-benefits">
          <h2>Get new offers by email or Telegram</h2>
          <p>Choose your district, rent and upfront contribution. Set separate alerts for housing providers and private transfers.</p>
          <h2><a className="beta-link" href="/dashboard/taken">Compare Vienna’s property market</a></h2>
          <p>Track asking prices, price cuts and time online by district and agency each month.{!profilePro && ' Open Market with your MCP key or management key.'}</p>
          <h2>Search with your AI assistant</h2>
          <p>Compare contributions across flats, open the listings and check price drops on homes for sale. Alerts work without AI.</p>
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
    <section className="beta-guide">
      <div>
        <h2>Using Pro</h2>
        <details>
          <summary>How do I set up alerts?</summary>
          <p>{!profilePro && 'Save your management key in the checkout browser. '}In <a className="beta-link" href="/alerts">My alerts</a>, choose a feed and delivery channel. Confirm your email if you use it. You can keep up to {MAX_SAVED_ALERTS} alerts and sign in on another device with {profilePro ? 'Google' : 'your management key'}.</p>
        </details>
        <details open={Boolean(member)}>
          <summary>Connect your assistant via MCP</summary>
          <p id="connect">{profilePro ? <><a className="beta-link" href="/mcp/account">Manage your MCP key</a> with your Google account.</>
            : 'After payment, your MCP key goes to the email address you entered at Stripe. Keep the management key private.'} Store your MCP key in a client that supports Streamable HTTP and custom headers.</p>
          <code>{site}/api/mcp</code>
          <code>Authorization: Bearer YOUR_MCP_KEY</code>
          <p>For market insights, ask “Use market_insights to compare asking prices and time online in 1020 over the last year.”</p>
          <p>Try “Find three-room co-ops in 1020 with rent under €900. Compare upfront costs and give me the links.”</p>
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
          <p><a className="beta-link" href="/dashboard">Browse listings</a>, use the map, compare apartments and save searches without a subscription.</p>
        </details>
        <p className="mt-6">Questions? <a className="beta-link" href="/legal#contact">Contact us</a></p>
      </div>
      <Suspense fallback={<div className="market-sample">Comparing districts…</div>}><MarketExample /></Suspense>
    </section>
  </main>;
}
