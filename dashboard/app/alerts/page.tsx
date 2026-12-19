import { getDb } from '@/lib/mongodb';
import { offer } from '@/lib/mcp/billing';
import { Alerts } from './Alerts';

export const dynamic = 'force-dynamic';

export default async function AlertsPage() {
  return <Alerts offer={await offer(getDb())} />;
}
