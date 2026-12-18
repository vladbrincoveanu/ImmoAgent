import { cookies } from 'next/headers';
import { getDb } from '@/lib/mongodb';
import { memberReservation } from '@/lib/mcp/alert-access';
import { validateDistrict } from '@/lib/validators';
import { Market } from './Market';
import '../../mcp/mcp.css';

export default async function MarketPage({ searchParams }: { searchParams: Promise<{ district?: string }> }) {
  const { district } = await searchParams;
  const db = getDb();
  const member = db ? await memberReservation(db, await cookies()).catch(() => undefined) : undefined;
  return <Market locked={member === null} initialDistrict={typeof district === 'string' ? validateDistrict(district) ?? '' : ''} />;
}
