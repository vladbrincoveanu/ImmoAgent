'use client';

import React, { useState, useCallback, useEffect, useMemo, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { type ViewportBounds, type LayerState, type StationFeature, type SchoolFeature } from '@/components/MapView';
import { MapTopBar } from '@/components/MapTopBar';
import { MapFilterPopover, type MapFilterState, COMMUTE_COORDS } from '@/components/MapFilterPopover';
import { MapLayersPopover } from '@/components/MapLayersPopover';
import { ListingRail } from '@/components/ListingRail';
import { ListingDetail } from '@/components/ListingDetail';
import { SelectedCard } from '@/components/SelectedCard';
import { FilterDrawer } from '@/components/FilterDrawer';
import { CompactListingStrip } from '@/components/CompactListingStrip';
import { ProfileSelector } from '@/components/ProfileSelector';
import { MapListing } from '@/lib/types';
import { useListingsSSE } from '@/lib/sse';
import { DEFAULT_PROFILE, isValidProfile } from '@/lib/profile';
import { useFilters } from '@/lib/useFilters';

const MapViewDynamic = dynamic(
  () => import('@/components/MapView').then((m) => m.MapView),
  { ssr: false, loading: () => <MapLoadingState /> }
);

function MapLoadingState() {
  return (
    <div className="h-full w-full flex items-center justify-center bg-gray-100">
      <p className="text-gray-500">Loading map...</p>
    </div>
  );
}

function MapPage() {
  const searchParams = useSearchParams();
  const {
    minScore, district, sortBy, maxPrice, showUnfinanceable,
    equity, rate, maxEquity, profile, belowAvgPct,
    destName, destLat, destLon, maxCommute, genossenschaft,
    update,
  } = useFilters();

  const [listings, setListings] = useState<MapListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
  const [bounds, setBounds] = useState<ViewportBounds | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [mobile, setMobile] = useState(false);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layers, setLayers] = useState<LayerState>({
    listings: true,
    stations: false,
    schools: false,
    heatmap: false,
  });
  const [stationData, setStationData] = useState<StationFeature[]>([]);
  const [schoolData, setSchoolData] = useState<SchoolFeature[]>([]);

  const { newListings } = useListingsSSE();

  useEffect(() => {
    let cancelled = false;
    fetch('/api/geo/infrastructure')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !Array.isArray(data?.features)) return;
        const feats = data.features as Array<StationFeature | SchoolFeature>;
        setStationData(feats.filter((f): f is StationFeature => f.properties.kind === 'ubahn'));
        setSchoolData(feats.filter((f): f is SchoolFeature => f.properties.kind === 'school'));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 767px)');
    const onChange = () => {
      setMobile(narrow.matches);
      setFilterDrawerOpen(false);
      setFiltersOpen(false);
      setLayersOpen(false);
    };
    onChange();
    narrow.addEventListener('change', onChange);
    return () => narrow.removeEventListener('change', onChange);
  }, []);

  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function fetchListings() {
      setFailed(false);
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (minScore !== '0') params.set('min_score', minScore);
        if (district) params.set('district', district);
        params.set('sort', sortBy);
        if (profile !== DEFAULT_PROFILE) params.set('profile', profile);
        if (maxPrice) params.set('max_price', maxPrice);
        if (maxEquity) params.set('max_equity', maxEquity);
        if (equity) params.set('equity', equity);
        if (rate) params.set('rate', rate);
        if (showUnfinanceable) params.set('unfinanceable', 'true');
        if (belowAvgPct) params.set('below_avg_pct', belowAvgPct);
        if (genossenschaft) params.set('genossenschaft', 'true');

        const res = await fetch(`/api/listings/map?${params}`, { signal: controller.signal });
        if (!res.ok) throw new Error('Map unavailable');
        const data = await res.json();
        if (!controller.signal.aborted) setListings(data.listings ?? []);
      } catch {
        if (controller.signal.aborted) return;
        setListings([]);
        setFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    // Requery when a listing arrives so the server applies the current search and sort order.
    fetchListings();
    return () => controller.abort();
  }, [minScore, district, sortBy, profile, maxPrice, maxEquity, equity, rate, showUnfinanceable,
      belowAvgPct, genossenschaft, newListings, retry]);

  const filteredListings = useMemo(() => {
    const maxPriceNum = maxPrice ? Number(maxPrice) : null;
    const maxEquityNum = maxEquity ? Number(maxEquity) : null;
    const maxCommuteNum = maxCommute ? Number(maxCommute) : null;
    const destLatNum = destLat ? Number(destLat) : null;
    const destLonNum = destLon ? Number(destLon) : null;
    const WALK_KMH = 4.8;
    function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
      const R = 6371;
      const dLat = (b.lat - a.lat) * Math.PI / 180;
      const dLon = (b.lon - a.lon) * Math.PI / 180;
      const lat1 = a.lat * Math.PI / 180;
      const lat2 = b.lat * Math.PI / 180;
      const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(x));
    }
    return listings.filter((l) => {
      if (maxPriceNum != null && Number.isFinite(maxPriceNum) && l.price_total != null && l.price_total > maxPriceNum) return false;
      if (maxEquityNum != null && Number.isFinite(maxEquityNum) && l.estimated_equity_eur != null && l.estimated_equity_eur > maxEquityNum) return false;
      if (
        !showUnfinanceable &&
        l.estimated_down_pct != null &&
        l.estimated_down_pct > 30 &&
        l.bank_score_confidence !== 'low'
      ) return false;
      if (belowAvgPct) {
        const threshold = Number(belowAvgPct);
        if (Number.isFinite(threshold) && l.price_vs_avg_pct != null && l.price_vs_avg_pct > -threshold) return false;
      }
      if (maxCommuteNum != null && Number.isFinite(maxCommuteNum) && destLatNum != null && destLonNum != null) {
        if (l.coordinates) {
          const km = haversineKm(l.coordinates, { lat: destLatNum, lon: destLonNum });
          const walkMin = Math.round((km / WALK_KMH) * 60);
          if (walkMin > maxCommuteNum) return false;
        }
      }
      return true;
    });
  }, [listings, maxPrice, maxEquity, showUnfinanceable, belowAvgPct, maxCommute, destLat, destLon]);

  const viewportListings = useMemo(() => {
    if (!bounds) return filteredListings;
    return filteredListings.filter((l) => {
      if (!l.coordinates) return false;
      const { lat, lon } = l.coordinates;
      return lat >= bounds.south && lat <= bounds.north && lon >= bounds.west && lon <= bounds.east;
    });
  }, [filteredListings, bounds]);

  const noCoordCount = useMemo(
    () => filteredListings.filter((l) => !l.coordinates).length,
    [filteredListings]
  );

  const selectedListing = useMemo(
    () => filteredListings.find((l) => l._id === selectedListingId) ?? null,
    [filteredListings, selectedListingId]
  );

  // MapFilterState translation: useFilters (URL) state ↔ MapFilterPopover local state
  const mapFilterState: MapFilterState = useMemo(() => ({
    district,
    minScore: Number(minScore) || 0,
    maxPrice: Number(maxPrice) || 0,
    commuteTo: destName,
    maxCommute: Number(maxCommute) || 45,
  }), [district, minScore, maxPrice, destName, maxCommute]);

  const applyMapFilters = useCallback((next: MapFilterState) => {
    const coords = COMMUTE_COORDS[next.commuteTo] ?? null;
    update({
      district: next.district,
      minScore: String(next.minScore),
      maxPrice: String(next.maxPrice),
      destName: next.commuteTo,
      destLat: coords?.lat ?? '',
      destLon: coords?.lon ?? '',
      maxCommute: next.commuteTo ? String(next.maxCommute) : '',
    });
  }, [update]);

  // Active filter count for top-bar badge
  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (minScore && minScore !== '0') n += 1;
    if (district) n += 1;
    if (maxPrice && maxPrice !== '500000') n += 1;
    if (destName) n += 1;
    if (showUnfinanceable) n += 1;
    if (belowAvgPct) n += 1;
    if (profile !== DEFAULT_PROFILE) n += 1;
    if (genossenschaft) n += 1;
    return n;
  }, [minScore, district, maxPrice, destName, showUnfinanceable, belowAvgPct, profile, genossenschaft]);

  // Layer counts
  const layerCounts = useMemo(() => ({
    listings: filteredListings.length,
    stations: stationData.length,
    schools: schoolData.length,
    heatmap: 23,
  }), [filteredListings, stationData, schoolData]);

  const handlePinClick = useCallback((listing: MapListing) => {
    setSelectedListingId(listing._id);
  }, []);

  const handleCloseDetail = useCallback(() => {
    setDetailId(null);
    setSelectedListingId(null);
  }, []);

  const handleViewDetails = useCallback((id: string) => {
    setDetailId(id);
    setSelectedListingId(null);
  }, []);

  return (
    <main id="top" tabIndex={-1} className="flex flex-col h-[calc(100dvh-var(--nav))] bg-bg">
      {mobile ? (
        <header className="h-14 border-b bg-white flex items-center justify-between px-4 shrink-0">
          <h1 className="sr-only">Property Map</h1>
          <a href={`/dashboard${searchParams.size ? '?' + searchParams.toString() : ''}`}
            className="flex items-center text-sm font-medium">← List</a>
          <button type="button" aria-label="Open filters" onClick={() => setFilterDrawerOpen(true)}
            className="rounded-full px-4 bg-neutral-900 text-white text-sm font-medium">
            Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}
          </button>
        </header>
      ) : (
        <MapTopBar
          activeFilterCount={activeFilterCount}
          filtersOpen={filtersOpen}
          onFiltersClick={() => {
            setFiltersOpen((o) => !o);
            setLayersOpen(false);
          }}
          layersOpen={layersOpen}
          onLayersClick={() => {
            setLayersOpen((o) => !o);
            setFiltersOpen(false);
          }}
          genossenschaftOnly={genossenschaft}
          onGenossenschaftClick={() => update({ genossenschaft: !genossenschaft })}
          profileSlot={
            <ProfileSelector
              value={profile}
              onChange={(v) => {
                if (isValidProfile(v)) update({ profile: v });
              }}
            />
          }
          layersPopover={
            <MapLayersPopover
              open={layersOpen}
              layers={layers}
              onToggle={(k) => setLayers((s) => ({ ...s, [k]: !s[k] }))}
              counts={layerCounts}
            />
          }
          filterPopover={
            <MapFilterPopover
              open={filtersOpen}
              onClose={() => setFiltersOpen(false)}
              initial={mapFilterState}
              onApply={applyMapFilters}
            />
          }
        />
      )}

      <div className={`flex flex-1 min-h-0 ${mobile ? 'flex-col' : 'map-desktop'}`}>
        {!mobile && (
          <ListingRail
            listings={viewportListings}
            selectedId={selectedListingId}
            onSelect={setSelectedListingId}
            sortMode={sortBy}
            onSortChange={(sortBy) => update({ sortBy })}
            noCoordCount={noCoordCount}
          />
        )}

        <div className="flex-1 min-h-0 relative">
          {loading && listings.length === 0 ? <MapLoadingState /> : failed ? (
            <div className="grid h-full place-content-center gap-3 text-center" role="alert">
              <p>Couldn’t load listings.</p>
              <button onClick={() => setRetry(n => n + 1)} className="underline">Try again</button>
            </div>
          ) : filteredListings.length === 0 ? (
            <p className="h-full grid place-items-center text-neutral-600">No listings match your filters.</p>
          ) : (
            <MapViewDynamic
              listings={filteredListings}
              selectedListingId={selectedListingId}
              layers={layers}
              stationData={stationData}
              schoolData={schoolData}
              onPinClick={handlePinClick}
              onMapClick={handleCloseDetail}
              onBoundsChange={setBounds}
            />
          )}
          {selectedListing && !loading && !mobile && (
            <SelectedCard listing={selectedListing} onClose={handleCloseDetail} onViewDetails={handleViewDetails} />
          )}
        </div>

        {mobile && !failed && (!loading || listings.length > 0) && (
          <div data-testid="mobile-map-fallback" className="h-[40dvh] border-t bg-white overflow-y-auto shrink-0">
            <CompactListingStrip
              listings={filteredListings}
              hoveredId={null}
              highlightedId={selectedListingId}
              onHover={() => {}}
              onHoverEnd={() => {}}
              onClick={(l) => l._id === selectedListingId ? handleViewDetails(l._id) : setSelectedListingId(l._id)}
            />
          </div>
        )}
      </div>
      {filterDrawerOpen && <FilterDrawer onClose={() => setFilterDrawerOpen(false)} />}
      {detailId && <ListingDetail id={detailId} onClose={handleCloseDetail} />}
    </main>
  );
}

function MapPageWrapper() {
  return (
    <Suspense fallback={<div className="h-screen flex items-center justify-center bg-gray-100"><p className="text-gray-500">Loading map...</p></div>}>
      <MapPage />
    </Suspense>
  );
}

export default MapPageWrapper;
