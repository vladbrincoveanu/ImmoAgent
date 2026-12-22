'use client';

import { useListingPhotos } from '@/components/ListingPhoto';

import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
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
import { ActiveProfile, ProfileSelector } from '@/components/ProfileSelector';
import { usePro } from '@/components/AccountStatus';
import { ProResults } from '@/components/ProResults';
import { MapListing } from '@/lib/types';
import { useListingsSSE } from '@/lib/sse';
import { DEFAULT_PROFILE, isValidProfile } from '@/lib/profile';
import { defaultLtv, financing, financingParams } from '@/lib/financing';
import { setFinancingParams, setHomeRequirements, setWalkParams } from '@/lib/filters';
import { WalkLimitNotice } from '@/components/CommuteFilter';
import { validateObjectId } from '@/lib/validators';
import { walkLimit } from '@/lib/walk-limit';
import { useFilters, useHomeRequirements } from '@/lib/useFilters';
import { DEFAULT_MAP_QUERY, MAX_PURCHASE_AGE_MS, initialPurchasePage, type DashboardSnapshot } from '@/lib/dashboard-snapshot';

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

export function MapContent({ snapshot }: { snapshot: DashboardSnapshot<{ listings: MapListing[]; locked: boolean }> | null }) {
  const searchParams = useSearchParams();
  const focus = validateObjectId(searchParams.get('focus'))?.toLowerCase() ?? null;
  const filters = useFilters();
  const requirements = useHomeRequirements(filters);
  const {
    minScore, district, sortBy, maxPrice, showUnfinanceable,
    ltv, fees, rate, maxEquity, profile, belowAvgPct,
    destName, destLat, destLon, maxCommute, includeUnknownWalk, genossenschaft,
    update,
  } = filters;

  const [{ rows, query, locked }, setResults] = useState(() => {
    const initial = searchParams.size ? null : initialPurchasePage(snapshot);
    return { rows: initial?.listings ?? [], query: initial ? DEFAULT_MAP_QUERY : '', locked: !!initial?.locked };
  });
  const initialExpiry = useRef(query && snapshot ? snapshot.loadedAt + MAX_PURCHASE_AGE_MS : 0);
  const { listings, onPhotoError } = useListingPhotos(rows);
  const [loading, setLoading] = useState(!query);
  const [failed, setFailed] = useState(false);
  const [selectedListingId, setSelectedListingId] = useState(focus);
  useEffect(() => { setSelectedListingId(focus); }, [focus]);
  const selection = useRef(selectedListingId);
  useEffect(() => { selection.current = selectedListingId; }, [selectedListingId]);
  const [bounds, setBounds] = useState<ViewportBounds | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [mobile, setMobile] = useState(false);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layers, setLayers] = useState<LayerState>({
    listings: true,
    stations: false,
    schools: false,
    heatmap: false,
  });
  const [stationData, setStationData] = useState<StationFeature[]>([]);
  const [schoolData, setSchoolData] = useState<SchoolFeature[]>([]);

  const { updatesPending } = useListingsSSE();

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
    let fetching = false;
    let attemptsLeft = 0;
    let expiresAt = initialExpiry.current;
    async function fetchListings(background = false) {
      fetching = true;
      updatesPending.current = false;
      if (!background) {
        setFailed(false);
        setLoading(true);
      }
      try {
        const params = new URLSearchParams();
        if (focus) params.set('focus', focus);
        if (!genossenschaft && minScore !== '0') params.set('min_score', minScore);
        if (district) params.set('district', district);
        params.set('sort', sortBy);
        if (!genossenschaft && profile !== DEFAULT_PROFILE) params.set('profile', profile);
        if (maxPrice) params.set('max_price', maxPrice);
        setHomeRequirements(params, { ...requirements, genossenschaft });
        setFinancingParams(params, { maxEquity, ltv, fees });
        if (rate) params.set('rate', rate);
        setWalkParams(params, { maxCommute, destLat, destLon, includeUnknownWalk });
        if (showUnfinanceable) params.set('unfinanceable', 'true');
        if (belowAvgPct) params.set('below_avg_pct', belowAvgPct);
        if (genossenschaft) params.set('genossenschaft', 'true');

        // Prioritize a clicked pin before the result limit without making
        // the map treat a background update as a change of search.
        const query = params.toString();
        const selected = selection.current;
        if (background && selected) params.set('focus', selected);
        const res = await fetch(`/api/listings/map?${params}`, { signal: controller.signal });
        if (!res.ok) throw new Error('Map unavailable');
        const data = await res.json();
        if (controller.signal.aborted) return;
        attemptsLeft = 0;
        if (background && selection.current && selection.current !== selected) {
          updatesPending.current = true;
          return;
        }
        expiresAt = 0;
        setResults({ rows: data.listings ?? [], query, locked: !!data.locked });
        setFailed(false);
      } catch {
        if (controller.signal.aborted || background) return;
        setResults({ rows: [], query: '', locked: false });
        setFailed(true);
      } finally {
        fetching = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    // Only the first search can use the embedded result, including an empty one.
    initialExpiry.current = 0;
    if (!expiresAt) void fetchListings();
    const timer = setInterval(() => {
      if (fetching) return;
      // A stream may miss changes between the snapshot and connection.
      // Refresh once on expiry unless an earlier live update already replaced it.
      const expired = expiresAt > 0 && Date.now() >= expiresAt;
      if (expired) expiresAt = 0;
      if (expired || updatesPending.current) attemptsLeft = 3;
      if (attemptsLeft > 0) {
        attemptsLeft--;
        void fetchListings(true);
      }
    }, 15_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [focus, minScore, district, sortBy, profile, maxPrice, requirements, maxEquity, ltv, fees, rate, showUnfinanceable,
      belowAvgPct, maxCommute, destLat, destLon, includeUnknownWalk, genossenschaft, updatesPending, retry]);

  // The shared first page holds the free homes. Load the rest once Pro is confirmed.
  const pro = usePro();
  useEffect(() => { if (pro && locked) setRetry(n => n + 1); }, [pro, locked]);

  const walk = useMemo(() => walkLimit(maxCommute, destLat, destLon, includeUnknownWalk),
    [maxCommute, destLat, destLon, includeUnknownWalk]);
  const scenario = financingParams(searchParams);
  const matches = useMemo(() => {
    const maxPriceNum = maxPrice ? Number(maxPrice) : null;
    const maxEquityNum = maxEquity ? Number(maxEquity) : null;
    return listings.map(l => l.is_genossenschaft || scenario.ltv == null || !l.price_total || l.package_eur === null ? l : {
      ...l, financing: financing(l.package_eur ?? l.price_total, scenario.ltv, scenario.fees, scenario.rate),
    }).filter((l) => {
      if (!l.is_genossenschaft && !l.image_url) return false;
      if (maxPriceNum != null && Number.isFinite(maxPriceNum) && l.price_total != null && (l.package_eur === null || (l.package_eur ?? l.price_total) > maxPriceNum)) return false;
      const cash = l.is_genossenschaft ? null : ltv ? l.financing?.cash_needed_eur : l.estimated_equity_eur;
      if (maxEquityNum != null && Number.isFinite(maxEquityNum) && cash != null && cash > maxEquityNum) return false;
      if (
        !l.is_genossenschaft && !ltv && !showUnfinanceable &&
        l.estimated_down_pct != null &&
        l.estimated_down_pct > 30 &&
        l.bank_score_confidence !== 'low'
      ) return false;
      if (belowAvgPct) {
        const threshold = Number(belowAvgPct);
        if (Number.isFinite(threshold) && l.price_vs_avg_pct != null && l.price_vs_avg_pct > -threshold) return false;
      }
      return !walk || walk.matches(l);
    });
  }, [listings, scenario.ltv, scenario.fees, scenario.rate, ltv, maxPrice, maxEquity, showUnfinanceable, belowAvgPct, walk]);

  const verified = useMemo(() => matches.filter(l => l.coordinate_source === 'exact'), [matches]);
  const filteredListings = verifiedOnly ? verified : matches;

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
    maxPrice, ...requirements, ltv, fees, maxEquity, genossenschaft,
    commuteTo: destName,
    maxCommute: Number(maxCommute) || 45,
  }), [district, minScore, maxPrice, requirements, ltv, fees, maxEquity, genossenschaft, destName, maxCommute]);

  const applyMapFilters = useCallback((next: MapFilterState) => {
    const { minScore, commuteTo, maxCommute, ...fields } = next;
    const coords = COMMUTE_COORDS[commuteTo] ?? null;
    update({
      ...fields,
      minScore: String(minScore),
      destName: commuteTo,
      destLat: coords?.lat ?? '',
      destLon: coords?.lon ?? '',
      maxCommute: commuteTo ? String(maxCommute) : '',
    });
  }, [update]);

  // Active filter count for top-bar badge
  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (!genossenschaft && minScore && minScore !== '0') n += 1;
    if (district) n += 1;
    n += [maxPrice, ...Object.values(requirements)].filter(Boolean).length;
    if (destName) n += 1;
    if (showUnfinanceable) n += 1;
    if (belowAvgPct) n += 1;
    if (!genossenschaft && profile !== DEFAULT_PROFILE) n += 1;
    if (genossenschaft) n += 1;
    else n += Number(ltv !== String(defaultLtv)) + Number(!!maxEquity);
    return n;
  }, [minScore, district, maxPrice, requirements, destName, showUnfinanceable, belowAvgPct, profile,
    genossenschaft, ltv, maxEquity]);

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
    // Keep the selected card mounted so the dialog can return focus to it.
    setDetailId(id);
  }, []);

  return (
    <main id="top" tabIndex={-1} className="map-page">
      <MapTopBar
        listHref={mobile ? `/dashboard${searchParams.size ? '?' + searchParams.toString() : ''}` : undefined}
        activeFilterCount={activeFilterCount}
        filtersOpen={filtersOpen}
        onFiltersClick={() => {
          if (mobile) setFilterDrawerOpen(true);
          else setFiltersOpen((o) => !o);
          setLayersOpen(false);
        }}
        layersOpen={layersOpen}
        onLayersClick={() => {
          setLayersOpen((o) => !o);
          setFiltersOpen(false);
        }}
        genossenschaftOnly={genossenschaft}
        onGenossenschaftClick={() => {
          handleCloseDetail();
          setLayersOpen(false);
          setFiltersOpen(false);
          update({ genossenschaft: !genossenschaft });
        }}
        profileSlot={!genossenschaft &&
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
            verifiedCount={verified.length}
            verifiedOnly={verifiedOnly}
            onVerifiedChange={setVerifiedOnly}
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

      <ActiveProfile className="px-[var(--gut)] py-2 border-b border-[var(--rule)]" />
      {focus && selectedListingId === focus && !loading && !failed && !selectedListing?.coordinates && (
        <p role="status" className="py-2 text-center text-sm">This listing is unavailable on the map with these filters.</p>
      )}
      {locked && !pro && <ProResults className="border-b border-[var(--rule)] px-[var(--gut)] py-2 text-sm" />}
      {walk && <WalkLimitNotice minutes={walk.minutes} includeUnknown={walk.includeUnknown} verifiedOnly={verifiedOnly} />}

      <div className={`flex flex-1 min-h-0 ${mobile ? 'flex-col' : 'map-desktop'}`}>
        {!mobile && (
          <ListingRail
            listings={viewportListings}
            onPhotoError={onPhotoError}
            selectedId={selectedListingId}
            onSelect={setSelectedListingId}
            rental={genossenschaft}
            sortMode={sortBy}
            onSortChange={(sortBy) => update({ sortBy })}
            noCoordCount={noCoordCount}
          />
        )}

        <div className="flex-1 min-h-0 relative">
          {/* Open the map on the full list, not on the free homes it replaces. */}
          {loading && (listings.length === 0 || (pro && locked)) ? <MapLoadingState /> : failed ? (
            <div className="grid h-full place-content-center gap-3 text-center" role="alert">
              <p>Couldn’t load listings.</p>
              <button onClick={() => setRetry(n => n + 1)} className="underline">Try again</button>
            </div>
          ) : filteredListings.length === 0 ? (
            <div className="h-full grid place-content-center gap-2 text-center text-neutral-600">
              {verifiedOnly ? 'No verified entrances match your filters.' : 'No listings match your filters.'}
              {verifiedOnly && <button className="underline" onClick={() => setVerifiedOnly(false)}>Include approximate locations</button>}
            </div>
          ) : (
            <MapViewDynamic
              viewKey={[query, verifiedOnly].join(':')}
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
            <SelectedCard onPhotoError={onPhotoError} listing={selectedListing} onClose={handleCloseDetail} onViewDetails={handleViewDetails} />
          )}
        </div>

        {mobile && !failed && filteredListings.length > 0 && (
          <div data-testid="mobile-map-fallback" className="shrink-0 min-h-0">
            <CompactListingStrip
              listings={filteredListings}
              onPhotoError={onPhotoError}
              highlightedId={selectedListingId}
              onClick={(l) => l._id === selectedListingId ? handleViewDetails(l._id) : setSelectedListingId(l._id)}
            />
          </div>
        )}
      </div>
      {(failed || !filteredListings.length) && !loading && (
        <a href="/legal" className="py-2 text-center text-sm underline">Privacy, terms &amp; legal notice</a>
      )}
      {filterDrawerOpen && <FilterDrawer onClose={() => setFilterDrawerOpen(false)} />}
      {detailId && <ListingDetail id={detailId} onClose={() => setDetailId(null)} />}
    </main>
  );
}
