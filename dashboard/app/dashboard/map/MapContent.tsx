'use client';

import { useListingPhotos } from '@/components/ListingPhoto';

import React, { useState, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { type ViewportBounds, type LayerState, type StationFeature, type SchoolFeature } from '@/components/MapView';
import { MapTopBar } from '@/components/MapTopBar';
import { MapLayersPopover } from '@/components/MapLayersPopover';
import { ListingRail } from '@/components/ListingRail';
import { ListingDetail } from '@/components/ListingDetail';
import { useRankingSettings } from '@/components/RankingSettings';
import { SelectedCard } from '@/components/SelectedCard';
import { FilterDrawer } from '@/components/FilterDrawer';
import { CompactListingStrip } from '@/components/CompactListingStrip';
import { SHORTLIST_KEY, useShortlist } from '@/components/Shortlist';
import { usePro } from '@/components/AccountStatus';
import { ProResults } from '@/components/ProResults';
import { MapListing } from '@/lib/types';
import { useListingsSSE } from '@/lib/sse';
import { DEFAULT_PROFILE } from '@/lib/profile';
import { buyerFinancing, defaultLtv, financingParams } from '@/lib/financing';
import { setFinancingParams, setHomeRequirements, setWalkParams } from '@/lib/filters';
import { WalkLimitNotice } from '@/components/CommuteFilter';
import { validateObjectId } from '@/lib/validators';
import { walkLimit } from '@/lib/walk-limit';
import { FirstPaint, useFilters, useHomeRequirements, useOpenListing, useSearch } from '@/lib/useFilters';
import { DEFAULT_MAP_QUERY, INVALIDATED_KEY, MAX_PURCHASE_AGE_MS, initialPurchasePage, type DashboardSnapshot } from '@/lib/dashboard-snapshot';

const MapViewDynamic = dynamic(
  () => import('@/components/MapView').then((m) => m.MapView),
  { ssr: false, loading: () => <MapLoadingState /> }
);

const NARROW = '(max-width: 767px)';

function MapLoadingState() {
  return (
    <div data-testid="map-loading" className="h-full w-full flex items-center justify-center bg-gray-100">
      <p className="text-gray-500">Loading map...</p>
    </div>
  );
}

type Preloaded = { snapshot: DashboardSnapshot<{ listings: MapListing[]; locked: boolean }> | null };

/** The shared page's homes as plain HTML, visible before any script runs. The interactive page replaces it. */
export function MapFirstPaint({ snapshot }: Preloaded) {
  // The HTML is the same for everyone. Each screen keeps its own list. A filtered link, or a browser
  // that knows of a withdrawal or hid one of these homes, only keeps the loading note.
  return <FirstPaint.Provider value={true}>
    <fieldset disabled className="contents"><MapContent snapshot={snapshot} /></fieldset>
    <script dangerouslySetInnerHTML={{ __html: `{
      const page = document.currentScript.previousElementSibling.firstElementChild;
      const own = key => { try { return JSON.parse(localStorage.getItem(key)); } catch {} };
      page.querySelector(matchMedia('${NARROW}').matches ? '[data-testid=listing-rail]' : '[data-testid=mobile-map-fallback]')?.remove();
      if (location.search || own('${INVALIDATED_KEY}') >= ${snapshot?.loadedAt ?? 0}
        || own('${SHORTLIST_KEY}')?.hidden?.some?.(id => page.querySelector('[data-id="' + CSS.escape(id) + '"]')))
        page.replaceChildren(page.querySelector('[data-testid=map-loading]'));
    }` }} />
  </FirstPaint.Provider>;
}

export function MapContent({ snapshot }: Preloaded) {
  const preview = useContext(FirstPaint);
  const searchParams = useSearch();
  const focus = validateObjectId(searchParams.get('focus'))?.toLowerCase() ?? null;
  const filters = useFilters();
  const requirements = useHomeRequirements(filters);
  const {
    minScore, district, sortBy, maxPrice, showUnfinanceable,
    ltv, fees, maxEquity, profile, belowAvgPct,
    destName, destLat, destLon, maxCommute, includeUnknownWalk, genossenschaft,
    update,
  } = filters;

  // Rank by the buyer's own address corrections, like the list.
  const settings = useRankingSettings();
  const preferences = !genossenschaft && profile === DEFAULT_PROFILE ? settings.preferences : undefined;

  const [{ rows, query, locked }, setResults] = useState(() => {
    // Show a stale shared page at once, like the list does. The first search replaces it.
    const initial = searchParams.size ? null : initialPurchasePage(snapshot, Infinity);
    return { rows: initial?.listings ?? [], query: initial ? DEFAULT_MAP_QUERY : '', locked: !!initial?.locked };
  });
  const [fresh] = useState(() => !!query && !!initialPurchasePage(snapshot));
  const initialExpiry = useRef(fresh && snapshot ? snapshot.loadedAt + MAX_PURCHASE_AGE_MS : 0);
  const { listings, onPhotoError } = useListingPhotos(rows);
  const [loading, setLoading] = useState(!fresh);
  const [failed, setFailed] = useState(false);
  const [selectedListingId, setSelectedListingId] = useState(focus);
  // A linked home opens among all results. Once the buyer uses the map, load the area they look at.
  const [explored, setExplored] = useState(false);
  useEffect(() => {
    setSelectedListingId(focus);
    setExplored(false);
  }, [focus]);
  const selection = useRef(selectedListingId);
  useEffect(() => { selection.current = selectedListingId; }, [selectedListingId]);
  const [bounds, setBounds] = useState<ViewportBounds | null>(null);
  const { id: detailId, open: openListing, close: closeListing } = useOpenListing();
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  // The server only draws the first paint, which holds the lists of both screens.
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW).matches);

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
    const narrow = window.matchMedia(NARROW);
    const onChange = () => {
      setMobile(narrow.matches);
      setFilterDrawerOpen(false);
      setLayersOpen(false);
    };
    onChange();
    narrow.addEventListener('change', onChange);
    return () => narrow.removeEventListener('change', onChange);
  }, []);

  const [viewport, setViewport] = useState('');
  useEffect(() => {
    if (!bounds || genossenschaft || (focus && !explored)) return setViewport('');
    const timer = setTimeout(() => setViewport([bounds.south, bounds.west, bounds.north, bounds.east].join(',')), 300);
    return () => clearTimeout(timer);
  }, [bounds, genossenschaft, focus, explored]);

  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;
    let attemptsLeft = 0;
    let expiresAt = initialExpiry.current;
    async function fetchListings(background = false) {
      fetching = true;
      // Another search may be a shared copy from before the new home.
      if (background) updatesPending.current = false;
      if (!background) {
        setFailed(false);
        setLoading(true);
      }
      let query = '';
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
        setWalkParams(params, { maxCommute, destLat, destLon, includeUnknownWalk });
        if (showUnfinanceable) params.set('unfinanceable', 'true');
        if (belowAvgPct) params.set('below_avg_pct', belowAvgPct);
        if (genossenschaft) params.set('genossenschaft', 'true');

        // Prioritize a clicked pin before the result limit without making
        // the map treat a background update as a change of search.
        query = params.toString();
        if (viewport) params.set('bounds', viewport);
        const selected = selection.current;
        if (background && selected) params.set('focus', selected);
        // New homes must not wait for the shared copy of this search to expire.
        if (background) params.set('refresh', '1');
        const res = await fetch(`/api/listings/map?${params}`, { signal: controller.signal,
          ...(preferences && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(preferences) }),
        });
        if (!res.ok) throw new Error('Map unavailable');
        const data = await res.json();
        if (controller.signal.aborted) return;
        attemptsLeft = 0;
        if (background && selection.current && selection.current !== selected) {
          updatesPending.current = true;
          return;
        }
        expiresAt = background ? 0 : Date.now() + MAX_PURCHASE_AGE_MS;
        setResults({ rows: data.listings ?? [], query, locked: !!data.locked });
        setFailed(false);
      } catch {
        if (controller.signal.aborted || background) return;
        // The homes already loaded still match this search. Only the new area is missing.
        setResults(last => viewport && last.query === query ? last : { rows: [], query: '', locked: false });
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
  }, [viewport, focus, minScore, district, sortBy, profile, maxPrice, requirements, maxEquity, ltv, fees, showUnfinanceable,
      belowAvgPct, maxCommute, destLat, destLon, includeUnknownWalk, genossenschaft, updatesPending, retry, preferences]);

  // The shared first page holds the free homes. Load the rest once Pro is confirmed.
  const pro = usePro();
  useEffect(() => { if (pro && locked) setRetry(n => n + 1); }, [pro, locked]);

  const walk = useMemo(() => walkLimit(maxCommute, destLat, destLon, includeUnknownWalk),
    [maxCommute, destLat, destLon, includeUnknownWalk]);
  const { ltv: share, cash: available, fees: feeShare, rate: yearlyRate } = financingParams(searchParams);
  const scenario = useMemo(() => ({ ltv: share, cash: available, fees: feeShare, rate: yearlyRate }), [share, available, feeShare, yearlyRate]);
  const matches = useMemo(() => {
    const maxPriceNum = maxPrice ? Number(maxPrice) : null;
    const maxEquityNum = maxEquity ? Number(maxEquity) : null;
    return listings.map(l => l.is_genossenschaft || scenario.ltv == null || !l.price_total || l.package_eur === null ? l : {
      ...l, financing: buyerFinancing(l.package_eur ?? l.price_total, scenario, l.estimated_down_pct, l),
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
        // The server drops homes without a comparison. Hide them at once instead of until its answer arrives.
        const pct = l.price_vs_avg_pct ?? (threshold > 0 && !l.is_genossenschaft ? Infinity : null);
        if (Number.isFinite(threshold) && pct != null && pct > -threshold) return false;
      }
      return !walk || walk.matches(l);
    });
  }, [listings, scenario, ltv, maxPrice, maxEquity, showUnfinanceable, belowAvgPct, walk]);

  const verified = useMemo(() => matches.filter(l => l.coordinate_source === 'exact'), [matches]);
  const { hidden } = useShortlist();
  const filteredListings = useMemo(() => (verifiedOnly ? verified : matches).filter(row => !hidden.includes(row._id)),
    [hidden, verifiedOnly, verified, matches]);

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

  const opened = rows.find(row => row._id === detailId);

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

  const handleCloseDetail = useCallback(() => setSelectedListingId(null), []);

  return (
    <main id="top" tabIndex={-1} className="map-page">
      <MapTopBar
        mobile={mobile}
        activeFilterCount={activeFilterCount}
        filtersOpen={filterDrawerOpen}
        onFiltersClick={() => {
          setFilterDrawerOpen(true);
          setLayersOpen(false);
        }}
        layersOpen={layersOpen}
        onLayersClick={() => setLayersOpen((o) => !o)}
        genossenschaftOnly={genossenschaft}
        onGenossenschaftClick={() => {
          handleCloseDetail();
          setLayersOpen(false);
              update({ genossenschaft: !genossenschaft });
        }}
        profileSlot={null}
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
      />

      {focus && selectedListingId === focus && !loading && !failed && !selectedListing?.coordinates && (
        <p role="status" className="py-2 text-center text-sm">This listing is unavailable on the map with these filters.</p>
      )}
      {locked && !pro && <ProResults className="border-b border-[var(--rule)] px-[var(--gut)] py-2 text-sm" />}
      {walk && <WalkLimitNotice minutes={walk.minutes} includeUnknown={walk.includeUnknown} verifiedOnly={verifiedOnly} />}

      <div className={`flex flex-1 min-h-0 ${preview ? 'max-md:flex-col' : mobile ? 'flex-col' : 'map-desktop'}`}>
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

        <div className="flex-1 min-h-0 relative" onPointerDownCapture={() => setExplored(true)}
          onWheelCapture={() => setExplored(true)} onKeyDownCapture={() => setExplored(true)}>
          {/* Open the map on the full list, not on the free homes it replaces. */}
          {preview || (loading && !viewport && (listings.length === 0 || (pro && locked))) ? <MapLoadingState /> : failed && !viewport ? (
            <div className="grid h-full place-content-center gap-3 text-center" role="alert">
              <p>Couldn’t load listings.</p>
              <button onClick={() => setRetry(n => n + 1)} className="underline">Try again</button>
            </div>
          ) : !viewport && filteredListings.length === 0 ? (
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
          {/* A failed or slow area keeps the map where the buyer moved it. */}
          {!!viewport && failed && <p className="absolute z-[500] top-3 left-16 bg-white rounded p-2 text-sm" role="alert">
            Couldn’t load this area. <button onClick={() => setRetry(n => n + 1)} className="underline">Try again</button>
          </p>}
          {!!viewport && !failed && (loading || filteredListings.length === 0) &&
            <p className="absolute z-[500] top-3 left-16 bg-white rounded p-2 text-sm" role="status">
              {loading ? 'Loading homes in this area…' : 'No listings match your filters.'}</p>}
          {selectedListing && !mobile && (
            <SelectedCard onPhotoError={onPhotoError} listing={selectedListing} onClose={handleCloseDetail} onViewDetails={openListing} />
          )}
        </div>

        {(mobile || preview) && filteredListings.length > 0 && (
          <div data-testid="mobile-map-fallback" className={`shrink-0 min-h-0${preview ? ' md:hidden' : ''}`}>
            <CompactListingStrip
              listings={filteredListings}
              onPhotoError={onPhotoError}
              highlightedId={selectedListingId}
              onClick={(l) => l._id === selectedListingId ? openListing(l._id) : setSelectedListingId(l._id)}
            />
          </div>
        )}
      </div>
      {(failed || !filteredListings.length) && !loading && (
        <a href="/legal" className="py-2 text-center text-sm underline">Privacy, terms &amp; legal notice</a>
      )}
      {filterDrawerOpen && <FilterDrawer onClose={() => setFilterDrawerOpen(false)} />}
      {detailId && <ListingDetail id={detailId} onClose={closeListing} settings={settings}
        ranking={opened?.ranking} priceWarning={opened?.price_warning} />}
    </main>
  );
}
