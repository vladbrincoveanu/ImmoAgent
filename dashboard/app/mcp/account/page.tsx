import { contact, site } from '@/lib/site';
import { cookies } from 'next/headers';
import { getDb } from '@/lib/mongodb';
import { currentAccount, profileMarker } from '@/lib/user';
import { profileMembership } from '@/lib/mcp/alert-access';
import { KeyForm } from './KeyForm';
import '../mcp.css';

export const metadata = { title: 'Manage Pro access', robots: { index: false, follow: false }, referrer: 'no-referrer' as const };

export default async function Account() {
  const db = getDb();
  const jar = await cookies();
  const member = db && await profileMembership(db, await currentAccount(db, jar));
  return <main className="wrap beta manage" id="top">
    <h1>Your Pro access</h1>
    {member ? <p>Your Google account includes <a className="beta-link" href="/alerts">co-op alerts</a> and <a className="beta-link" href="/dashboard/taken">Market history</a>. You only need a key to connect your AI assistant. Save it when it appears. You can replace it here at any time.</p>
      : <p>After payment, we email your MCP key to the address you used at Stripe. Within 24 hours, use this browser to save your separate management key for alerts and billing. You can also see your MCP key here once.</p>}
    <KeyForm profile={member ? { form: profileMarker(jar), hasKey: member.hasKey } : undefined} />
    <h2>Connect by Streamable HTTP</h2>
    <code>{site}/api/mcp</code><code>Authorization: Bearer YOUR_MCP_KEY</code>
    {!member && <p>Missing your email? Check spam, then <a className="beta-link" href={`mailto:${contact}?subject=MCP%20access`}>contact support</a> from your billing address. Keep both keys private.</p>}
  </main>;
}
