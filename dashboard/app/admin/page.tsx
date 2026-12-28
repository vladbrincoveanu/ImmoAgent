import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getDb } from '@/lib/mongodb';
import { adminMarker } from '@/lib/user';
import { BankScores } from './BankScores';
import { ScanStats } from './ScanStats';
import { Usage } from './Usage';
import '../mcp/mcp.css';

export const metadata = { title: 'Admin tools', robots: { index: false, follow: false } };

export default async function AdminPage() {
  const session = await cookies();
  const db = getDb();
  const marker = db && await adminMarker(db, session);
  if (!marker) redirect('/account');
  return <main className="wrap beta manage" id="top">
    <a className="beta-link" href="/account">My profile</a>
    <h1>Admin tools</h1>
    <h2><a className="beta-link" href="/admin/demand">Pro demand</a></h2>
    <p>See Google search queries, landing page conversions, paid subscriptions, waitlist requests and MCP feedback.</p>
    <h2><a className="beta-link" href="/admin/social">Social posts</a></h2>
    <p>Prepare, schedule and check posts for Instagram, TikTok and r/ImmoWien.</p>
    <BankScores marker={marker} />
    <ScanStats marker={marker} />
    <Usage marker={marker} />
  </main>;
}
