import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { districtTrend } from '@/lib/ranked-purchases';
import { validateDistrict } from '@/lib/validators';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ bezirk: string }> }
) {
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });

  const { bezirk } = await params;
  const district = validateDistrict(bezirk);
  const months = district ? await districtTrend(db, district) : [];

  // Like the heatmap, show the last prices at once and update them in the background.
  return NextResponse.json({ bezirk, months },
    months.length ? { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400' } } : undefined);
}
