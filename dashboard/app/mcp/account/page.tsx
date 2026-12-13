import { contact, site } from '@/lib/site';
import { KeyForm } from './KeyForm';
import '../mcp.css';

export const metadata = { title: 'Manage ImmoScouter Pro', robots: { index: false, follow: false }, referrer: 'no-referrer' as const };

export default function Account() {
  return <main className="wrap beta manage" id="top">
    <h1>Your Pro access</h1>
    <p>After checkout, claim your keys here within 24 hours using the same browser. Save them securely. Each new key appears only once.</p>
    <KeyForm />
    <h2>Connect by Streamable HTTP</h2>
    <code>{site}/api/mcp</code><code>Authorization: Bearer YOUR_MCP_KEY</code>
    <p>Lost your key? <a className="beta-link" href={`mailto:${contact}?subject=MCP%20access`}>Contact support</a> from your billing email. Never email a key.</p>
  </main>;
}
