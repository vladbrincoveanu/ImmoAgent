import { NextRequest, NextResponse } from 'next/server';
import { invalidatePurchasePages, isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { getDb } from '@/lib/mongodb';
import { topListings } from '@/lib/top-listings';

export async function GET(request: NextRequest) {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const { searchParams } = new URL(request.url);
    const { page } = await topListings(db, searchParams);
    const headers = searchParams.has('refresh') && isDefaultPurchasePage(searchParams)
      ? invalidatePurchasePages() : undefined;
    return NextResponse.json(page, { headers });
  } catch (err) {
    console.error('[/api/listings/top]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
