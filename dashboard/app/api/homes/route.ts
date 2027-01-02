import { NextRequest, NextResponse } from 'next/server';
import type { Document } from 'mongodb';
import { districts } from '@/lib/district-names';
import { isAdUrl } from '@/lib/favourites';
import { getDb } from '@/lib/mongodb';
import { priceTimeline } from '@/lib/property-prices';
import { freshSeconds, rankUmland } from '@/lib/umland';
import { rankHouses, type StoredHouse } from '@/lib/vienna-houses';

export const dynamic = 'force-dynamic';

/** One house, or one home outside Vienna, by the address of its ad. A saved one keeps this address as its ID. */
export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get('url') ?? '';
  if (!isAdUrl(url) || url.length > 510) return NextResponse.json({ error: 'Invalid ad address', field: 'url' }, { status: 400 });
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  try {
    const current = { _id: url, processed_at: { $gte: Date.now() / 1000 - freshSeconds } } as Document;
    const [house, near] = await Promise.all(['vienna_houses', 'umland_homes'].map(name => db.collection(name).findOne(current)));
    const row = house ?? near;
    // The buyer chose this home, so show it even when a search would need an opt-in for it.
    const home = house ? rankHouses([house as unknown as StoredHouse], [], { includeLeasehold: true, includeIndefinitelyRented: true })[0]
      : near && rankUmland([near as unknown as Parameters<typeof rankUmland>[0][number]])[0];
    if (!row || !home) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const offer = priceTimeline({ ...row, url });
    return NextResponse.json({
      url, title: home.title, price_total: home.price_total, area_m2: home.area_m2, rooms: home.rooms, image_url: home.image_url,
      source_enum: 'source' in home ? home.source : 'immo_sn', bezirk: home.postcode,
      place: 'town' in home ? home.town : districts[Math.floor(Number(home.postcode) / 10) % 100 - 1],
      kind: 'kind' in home && home.kind === 'apartment' ? 'Apartment' : 'House',
      status: 'status' in home ? home.status : null, price_sources: offer ? [offer] : [],
    });
  } catch (err) {
    console.error('[/api/homes]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
