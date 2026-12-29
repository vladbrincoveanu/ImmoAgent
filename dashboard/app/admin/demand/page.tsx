import { cookies } from 'next/headers';
import { getDb } from '@/lib/mongodb';
import { adminMarker } from '@/lib/user';
import { posthogEnabled } from '@/lib/posthog';
import { Demand } from './Demand';
import '../../mcp/mcp.css';

export const metadata = { title: 'Pro demand', robots: { index: false, follow: false } };

export default async function ReportPage() {
  const session = await cookies();
  const db = getDb();
  const marker = db && await adminMarker(db, session);
  return <main className="wrap beta manage" id="top">
    {marker && <a className="beta-link" href="/admin">Admin tools</a>}
    <h1>Pro demand</h1>
    <Demand marker={marker} posthog={posthogEnabled()} />
  </main>;
}
