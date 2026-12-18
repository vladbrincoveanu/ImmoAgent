import { NextRequest, NextResponse } from 'next/server';
import { estimateRent } from '@/lib/rent-estimate';
import { getDb } from '@/lib/mongodb';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const area = Number(searchParams.get('area_m2') ?? 0);
  const price = Number(searchParams.get('price_total') ?? 0);
  const bezirk = searchParams.get('bezirk');

  // Compute for a single listing by id
  const db = getDb();
  if (id) {
    if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    let oid: import('mongodb').ObjectId;
    try { oid = new (await import('mongodb')).ObjectId(id); }
    catch { return NextResponse.json({ error: 'Invalid id' }, { status: 400 }); }
    const listing = await db.collection('listings').findOne({ _id: oid }, { projection: { area_m2: 1, price_total: 1, bezirk: 1 } });
    if (!listing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json(estimateRent(listing.area_m2 as number, listing.price_total as number, listing.bezirk as string));
  }

  if (!area || !price) {
    return NextResponse.json({ error: 'Missing area_m2 or price_total' }, { status: 400 });
  }
  return NextResponse.json(estimateRent(area, price, bezirk));
}
