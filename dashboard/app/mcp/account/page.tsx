import { contact, site } from '@/lib/site';
import { KeyForm } from './KeyForm';
import '../mcp.css';

export const metadata = { title: 'Manage ImmoScouter Pro', robots: { index: false, follow: false }, referrer: 'no-referrer' as const };

export default function Account() {
  return <main className="wrap beta manage" id="top">
    <h1>Your Pro access</h1>
    <p>After payment, we email your MCP key to the address you used at Stripe. Within 24 hours, use this browser to save your separate management key for alerts and billing. You can also see your MCP key here once.</p>
    <KeyForm />
    <h2>Connect by Streamable HTTP</h2>
    <code>{site}/api/mcp</code><code>Authorization: Bearer YOUR_MCP_KEY</code>
    <p>Missing your email? Check spam, then <a className="beta-link" href={`mailto:${contact}?subject=MCP%20access`}>contact support</a> from your billing address. Keep both keys private.</p>
  </main>;
}
