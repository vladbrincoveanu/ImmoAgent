import { Suspense } from 'react';
import { DEFAULT_MAP_QUERY } from '@/lib/dashboard-snapshot';
import { mapListings } from '@/lib/map-listings';
import { freeSearch } from '@/lib/free-listings';
import { getDb } from '@/lib/mongodb';
import { MapContent, MapFirstPaint } from './MapContent';
import './map.css';

export const revalidate = 60;

async function mapSnapshot() {
  const db = getDb();
  if (!db) return null;
  try {
    const search = freeSearch(new URLSearchParams(DEFAULT_MAP_QUERY));
    const { rows, more, loadedAt } = await mapListings(db, search.params);
    // Let the browser ask again, like the list does.
    return { page: search.pick(rows, more), loadedAt };
  } catch (error) {
    console.error('[/dashboard/map] Could not preload pins', error);
    return null;
  }
}

export default async function MapPage() {
  const snapshot = await mapSnapshot();
  return (
    <Suspense fallback={<MapFirstPaint snapshot={snapshot} />}>
      <MapContent snapshot={snapshot} />
    </Suspense>
  );
}
