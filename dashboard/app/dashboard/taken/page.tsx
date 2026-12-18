import { cookies } from 'next/headers';
import { getDb } from '@/lib/mongodb';
import { canReadReport } from '@/lib/market-access';
import { validateDistrict } from '@/lib/validators';
import { Market } from './Market';
import '../../mcp/mcp.css';

export default async function MarketPage({ searchParams }: { searchParams: Promise<{ district?: string }> }) {
  const { district } = await searchParams;
  const initialDistrict = typeof district === 'string' ? validateDistrict(district) ?? '' : '';
  const db = getDb();
  const allowed = db && await canReadReport(db, await cookies(), 'page').catch(() => null);
  if (allowed === null) {
    const retry = initialDistrict ? `/dashboard/taken?district=${initialDistrict}` : '/dashboard/taken';
    return <main className="wrap beta manage" id="top" tabIndex={-1}>
      <h1>Vienna property market<span>.</span></h1>
      <p role="alert">We couldn’t verify your Market access.</p>
      <a className="beta-button" href={retry}>Try again</a>
    </main>;
  }
  return <Market locked={!allowed} initialDistrict={initialDistrict} />;
}
