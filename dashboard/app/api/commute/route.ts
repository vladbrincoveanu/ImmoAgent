import { NextRequest, NextResponse } from 'next/server';
import { validateCoordinates } from '@/lib/validators';
import stationsByDistrict from '@/data/ubahn_coordinates.json';

export const dynamic = 'force-dynamic';

// Bundle the same station data as the infrastructure map. A standalone
// dashboard deployment has no access to the scraper's sibling directory.
const stations = Object.entries(stationsByDistrict).flatMap(([postal, entries]) =>
  entries.map(station => ({ ...station, postal }))
);

const WALK_KMH = 4.8; // ~80m/min
const TRAIN_KMH = 30; // average U-Bahn including stops

function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const listing = validateCoordinates(searchParams.get('lat'), searchParams.get('lon'));
  const destination = validateCoordinates(searchParams.get('dest_lat'), searchParams.get('dest_lon'));
  const destName = searchParams.get('dest_name') ?? 'Destination';

  if (!listing || !destination) {
    return NextResponse.json({ error: 'Missing or invalid listing or destination coordinates' }, { status: 400 });
  }

  try {
    // Find nearest U-Bahn to listing
    let nearestToListing: typeof stations[number] | null = null;
    let minListingDist = Infinity;
    for (const s of stations) {
      const d = haversineKm(listing, s);
      if (d < minListingDist) { minListingDist = d; nearestToListing = s; }
    }

    // Find nearest U-Bahn to destination
    let nearestToDest: typeof stations[number] | null = null;
    let minDestDist = Infinity;
    for (const s of stations) {
      const d = haversineKm(destination, s);
      if (d < minDestDist) { minDestDist = d; nearestToDest = s; }
    }

    // Walk-only option
    const walkOnlyKm = haversineKm(listing, destination);
    const walkOnlyMin = Math.round((walkOnlyKm / WALK_KMH) * 60);

    // Transit option
    let transitMin: number | null = null;
    let transitRoute: { from: string; to: string; transfer: string | null } | null = null;
    if (nearestToListing && nearestToDest) {
      const walkToStation = (minListingDist / WALK_KMH) * 60;
      const trainMin = (haversineKm(nearestToListing, nearestToDest) / TRAIN_KMH) * 60;
      const walkFromStation = (minDestDist / WALK_KMH) * 60;
      const transferMin = 4; // average transfer / wait
      transitMin = Math.round(walkToStation + trainMin + walkFromStation + transferMin);

      // If same station, no transfer needed
      const sameStation = nearestToListing.name === nearestToDest.name && nearestToListing.postal === nearestToDest.postal;
      transitMin = sameStation
        ? Math.round(walkToStation + trainMin + walkFromStation)
        : Math.round(walkToStation + trainMin + walkFromStation + transferMin);
      transitRoute = {
        from: nearestToListing.name,
        to: nearestToDest.name,
        transfer: sameStation ? null : 'Change at central',
      };
    }

    const recommendTransit = transitMin != null && transitMin < walkOnlyMin;
    const recommendedMin = recommendTransit ? transitMin : walkOnlyMin;
    const recommendedMode: 'transit' | 'walk' = recommendTransit ? 'transit' : 'walk';

    return NextResponse.json({
      destination: { name: destName, ...destination },
      walk: { minutes: walkOnlyMin, km: Math.round(walkOnlyKm * 100) / 100 },
      transit: transitMin != null ? { minutes: transitMin, route: transitRoute } : null,
      recommended: { minutes: recommendedMin, mode: recommendedMode },
    }, { headers: { 'Cache-Control': 'public, max-age=300' } });
  } catch (err) {
    console.error('[/api/commute]', err);
    return NextResponse.json({ error: 'Failed to load transit data' }, { status: 500 });
  }
}
