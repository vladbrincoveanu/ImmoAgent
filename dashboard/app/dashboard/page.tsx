import { Suspense } from 'react';
import type { DashboardSnapshot } from '@/lib/dashboard-snapshot';
import { freeSearch } from '@/lib/free-listings';
import { getDb } from '@/lib/mongodb';
import { topListings } from '@/lib/top-listings';
import { firstHouses, loadHouses } from '@/lib/vienna-houses';
import { DashboardContent, DashboardFirstPaint } from './DashboardContent';

// Keep the public first page at the edge, with the homes a free search shows. The shared query tag also evicts
// this route when Refresh or a confirmed withdrawal invalidates the feed.
export const revalidate = 60;

async function dashboardSnapshot(): Promise<DashboardSnapshot | null> {
  try {
    const db = getDb();
    if (!db) return null;
    const search = freeSearch(new URLSearchParams('sort=score_desc&ranking=location'));
    const { page, loadedAt } = await topListings(db, search.params);
    const snapshot = { page: search.page(page), loadedAt };
    // Empty feeds need the browser's wider search. Serialize Mongo dates
    // the same way as /api/listings/top, including on the first cache miss.
    return snapshot.page.listings.length ? JSON.parse(JSON.stringify(snapshot)) : null;
  } catch (error) {
    console.error('[/dashboard] Could not preload listings', error);
    return null;
  }
}

async function dashboardHouses() {
  try {
    const db = getDb();
    return db && firstHouses((await loadHouses(db)).page);
  } catch (error) {
    // The browser asks for them again.
    console.error('[/dashboard] Could not preload houses', error);
    return null;
  }
}

export default async function DashboardPage() {
  const [snapshot, houses] = await Promise.all([dashboardSnapshot(), dashboardHouses()]);
  return (
    <Suspense fallback={<DashboardFirstPaint snapshot={snapshot} houses={houses} />}>
      <DashboardContent snapshot={snapshot} houses={houses} />
    </Suspense>
  );
}
