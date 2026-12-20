import { Suspense } from 'react';
import type { DashboardSnapshot } from '@/lib/dashboard-snapshot';
import { getDb } from '@/lib/mongodb';
import { topListings } from '@/lib/top-listings';
import { DashboardContent } from './DashboardContent';

// Keep the public first page at the edge. The shared query tag also evicts
// this route when Refresh or a confirmed withdrawal invalidates the feed.
export const revalidate = 60;

async function dashboardSnapshot(): Promise<DashboardSnapshot | null> {
  try {
    const db = getDb();
    if (!db) return null;
    const snapshot = await topListings(db, new URLSearchParams('unfinanceable=false&sort=score_desc&ranking=location'));
    // Empty feeds need the browser's wider search. Serialize Mongo dates
    // the same way as /api/listings/top, including on the first cache miss.
    return snapshot.page.listings.length ? JSON.parse(JSON.stringify(snapshot)) : null;
  } catch (error) {
    console.error('[/dashboard] Could not preload listings', error);
    return null;
  }
}

export default async function DashboardPage() {
  const snapshot = await dashboardSnapshot();
  return (
    <Suspense fallback={
      <main className="purchase-page wrap pt-8" aria-busy="true">
        <header className="search-heading"><div className="search-title"><h1>Vienna apartments</h1></div></header>
      </main>
    }>
      <DashboardContent snapshot={snapshot} />
    </Suspense>
  );
}
