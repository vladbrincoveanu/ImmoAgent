import { cookies } from 'next/headers';
import { getDb } from '@/lib/mongodb';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { Alerts } from './Alerts';

export const dynamic = 'force-dynamic';

export default async function AlertsPage() {
  const db = getDb();
  // Send signed-out visitors and search engines the offer, not a loading message.
  const [plan, locked] = await Promise.all([offer(db),
    db ? cookies().then(jar => membership(db, jar)).then(member => !member, () => false) : false]);
  return <Alerts offer={plan} locked={locked} />;
}
