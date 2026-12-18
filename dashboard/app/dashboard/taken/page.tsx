import { cookies } from 'next/headers';
import { getDb } from '@/lib/mongodb';
import { canReadReport } from '@/lib/market-access';
import { validateDistrict } from '@/lib/validators';
import { Market } from './Market';
import '../../mcp/mcp.css';

export default async function MarketPage({ searchParams }: { searchParams: Promise<{ district?: string }> }) {
  const { district } = await searchParams;
  const db = getDb();
  // An unavailable database should offer a retry. The report still verifies every request.
  const allowed = db && await canReadReport(db, await cookies()).catch(() => undefined);
  return <Market locked={allowed === false} initialDistrict={typeof district === 'string' ? validateDistrict(district) ?? '' : ''} />;
}
