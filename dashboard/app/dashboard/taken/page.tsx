import { cookies } from 'next/headers';
import { after } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { canReadReport } from '@/lib/market-access';
import { districtMedians } from '@/lib/market-report';
import { validateDistrict } from '@/lib/validators';
import { Market } from './Market';
import '../../mcp/mcp.css';

export default async function MarketPage({ searchParams }: { searchParams: Promise<{ district?: string }> }) {
  const { district } = await searchParams;
  const initialDistrict = typeof district === 'string' ? validateDistrict(district) ?? '' : '';
  const db = getDb();
  const allowed = db && await canReadReport(db, await cookies()).catch(() => null);
  if (allowed === null) {
    const retry = initialDistrict ? `/dashboard/taken?district=${initialDistrict}` : '/dashboard/taken';
    return <main className="wrap beta manage" id="top" tabIndex={-1}>
      <h1>Vienna property market<span>.</span></h1>
      <p role="alert">We couldn’t verify your Market access.</p>
      <a className="beta-button" href={retry}>Try again</a>
    </main>;
  }
  // The page still works as a sign-in screen without the prices.
  const loading = allowed || !db ? undefined : districtMedians(db).catch(error => {
    console.error('[/dashboard/taken] Could not load district prices', error);
    return undefined;
  });
  // A rebuild can take longer than a visitor should wait. Let it finish for the next one.
  if (loading) after(() => loading);
  const prices = await Promise.race([loading, new Promise<undefined>(resolve => setTimeout(resolve, 3_000))]);
  return <Market locked={!allowed} prices={prices} initialDistrict={initialDistrict} />;
}
