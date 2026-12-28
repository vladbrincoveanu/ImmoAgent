import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { districtMedians } from '@/lib/ranked-purchases';

export async function GET() {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }

    // The same homes and median as the comparison on the cards, with the same minimum sample.
    const districts = Object.fromEntries((await districtMedians(db) ?? [])
      .flatMap(({ id, live: { n, median } }) => n >= 10 && median ? [[id, { median_per_m2: Math.round(median), count: n }]] : []));

    // Prices move slowly. Show the last ones at once and update them in the background.
    return NextResponse.json({ districts }, { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400' } });
  } catch (err) {
    console.error('[/api/district-heatmap]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
