'use client';
import { freeListings } from '@/lib/site';

import { ShortlistLink, useShortlist } from '@/components/Shortlist';

import { useListingPhotos, usePhotographedListings } from '@/components/ListingPhoto';

import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { PlaceCredit } from '@/components/Neighbourhood';
import { TransitCredit } from '@/components/TransitDistances';
import { MarkOffer, usePro } from '@/components/AccountStatus';
import { ProResults } from '@/components/ProResults';
import { ListingCard } from '@/components/ListingCard';
import { FilterBar } from '@/components/FilterBar';
import { FilterDrawer } from '@/components/FilterDrawer';
import { HouseCard } from '@/components/HomeCards';
import { MoreHomes } from '@/components/MoreHomes';
import { ListingDetail } from '@/components/ListingDetail';
import { SmartInsightsPanel } from '@/components/SmartInsightsPanel';
import { ViewSwitch } from '@/components/ViewSwitch';
import { SaveSearchButton } from '@/components/SaveSearchButton';
import { ListingBase } from '@/lib/types';
import { buyerFinancing, financingParams } from '@/lib/financing';
import { paramsFromFilters, setFinancingParams, setHomeRequirements, setWalkParams } from '@/lib/filters';
import { WalkLimitNotice } from '@/components/CommuteFilter';
import { initialPurchasePage, observePurchaseInvalidation, recallAnswer, rememberAnswer, searchDelay,
  type DashboardSnapshot, type PurchasePage } from '@/lib/dashboard-snapshot';
import { mixHomes } from '@/lib/mix-homes';
import { alternativeSearch, purchaseMatches } from '@/lib/purchase-matches';
import { validateDistrict } from '@/lib/validators';
import { walkLimit } from '@/lib/walk-limit';
import { FirstPaint, useFilters, useHomeRequirements, useOpenListing, useSearch } from '@/lib/useFilters';
import { useHouses, type FoundHouses } from '@/lib/useHouses';
import { useRankingSettings } from '@/components/RankingSettings';
import type { RankingPreferences } from '@/lib/purchase-ranking';
import { DEFAULT_PROFILE } from '@/lib/profile';

async function loadPurchasePage(url: string, signal: AbortSignal, preferences?: RankingPreferences) {
  // A dropped connection can leave an HTTP 200 response with incomplete JSON.
  // Retry that read once, keeping the same filters and pagination offset.
  for (let attempt = 0; ; attempt++) {
    let retryable = true;
    try {
      const response = await fetch(url, { signal, cache: 'no-store',
        ...(preferences && { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(preferences) }),
      });
      await observePurchaseInvalidation(response);
      if (!response.ok) {
        retryable = [408, 500, 502, 503, 504].includes(response.status);
        throw new Error(`Listings request failed: ${response.status}`);
      }
      const data = await response.json();
      if (data?.error || !Array.isArray(data?.listings)) throw new Error('Invalid listings response');
      if (!preferences) rememberAnswer(url.replace('&refresh=1', ''), data, response);
      return data;
    } catch (error) {
      if (signal.aborted || attempt > 0 || !retryable) throw error;
      await new Promise(resolve => setTimeout(resolve, 400));
      signal.throwIfAborted();
    }
  }
}

type Preloaded = { snapshot: DashboardSnapshot | null; houses: FoundHouses | null };

/** The shared page's homes as plain HTML, visible before any script runs. The interactive page replaces it. */
export function DashboardFirstPaint(preloaded: Preloaded) {
  // The HTML is the same for every URL. A filtered link only keeps the heading until its own search starts.
  return <FirstPaint.Provider value={true}>
    <DashboardContent {...preloaded} />
    <script dangerouslySetInnerHTML={{ __html: `if(location.search)document.currentScript.previousElementSibling
      .querySelectorAll('.search-heading~*,.search-heading .result-count').forEach(e=>e.remove())` }} />
  </FirstPaint.Provider>;
}

export function DashboardContent({ snapshot, houses: preloadedHouses }: Preloaded) {
  const searchParams = useSearch();
  const filters = useFilters();
  const requirements = useHomeRequirements(filters);
  const { minEnergyClass, commissionFree, sources } = requirements;
  const {
    minScore, district, sortBy, maxPrice, showUnfinanceable,
    ltv, fees, rate, maxEquity, profile, belowAvgPct,
    destName, destLat, destLon, maxCommute, includeUnknownWalk, homeType, update,
  } = filters;

  // The static route is shared by every URL. Only seed the unfiltered entry,
  // never a deep link, a later filter change or a manual Refresh.
  const settings = useRankingSettings();
  const preferences = profile === DEFAULT_PROFILE ? settings.preferences : undefined;
  const [initial] = useState(() => searchParams.size ? null : initialPurchasePage(snapshot, Infinity));
  // Refresh a stale shared page in place.
  const [stale] = useState(() => !!initial && (!initialPurchasePage(snapshot)));
  const [rows, setListings] = useState<ListingBase[]>(initial?.listings ?? []);
  const [alternatives, setAlternatives] = useState<ListingBase[] | null>(null);
  const candidates = useMemo(() => {
    if (!alternatives?.length) return rows;
    const seen = new Set(rows.map(row => row._id));
    const extra = alternatives.filter(row => !seen.has(row._id)).map(row => ({ ...row, alternative: true }));
    return [...rows, ...extra];
  }, [rows, alternatives]);
  const { listings, onPhotoError } = usePhotographedListings(candidates);
  const [inventoryTotal, setInventoryTotal] = useState<number | null>(initial?.inventoryTotal ?? null);
  const [nextOffset, setNextOffset] = useState<number | null>(initial?.nextOffset ?? null);
  const [locked, setLocked] = useState(!!initial?.locked);
  const pro = usePro();
  // Homes from the previous search, or the shared first page on a direct link.
  const recent = listings.length ? listings
    : (snapshot?.page.listings ?? []).filter((row): row is typeof listings[number] => !!row.image_url);
  const inDistrict = district ? recent.filter(row => row.bezirk && district.split(',').map(validateDistrict).includes(row.bezirk)) : recent;
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [updating, setUpdating] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const { id: selectedId, open: openListing, close: closeListing } = useOpenListing();
  const [statsOpen, setStatsOpen] = useState(false);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  const walk = useMemo(() => walkLimit(maxCommute, destLat, destLon, includeUnknownWalk),
    [maxCommute, destLat, destLon, includeUnknownWalk]);
  const search = useMemo(() => {
    const params = new URLSearchParams();
    if (minScore !== '0') params.set('min_score', minScore);
    if (district) params.set('district', district);
    if (profile !== DEFAULT_PROFILE) params.set('profile', profile);
    if (maxPrice) params.set('max_price', maxPrice);
    setHomeRequirements(params, requirements);
    setFinancingParams(params, { maxEquity, ltv, fees });
    if (belowAvgPct) params.set('below_avg_pct', belowAvgPct);
    // Keep the full set of candidates for filters applied only in the browser.
    if (walk || showUnfinanceable) params.set('limit', '100');
    if (showUnfinanceable) params.set('unfinanceable', 'true');
    if (walk) setWalkParams(params, filters);
    // Fill the shorter default page with homes the dashboard can display.
    if (params.toString() === 'ltv=auto' && sortBy === 'score_desc') params.set('unfinanceable', 'false');
    if (profile === DEFAULT_PROFILE) params.set('ranking', 'location');
    params.set('sort', sortBy);
    return params.toString();
  }, [filters, minScore, district, sortBy, profile, maxPrice, requirements, maxEquity, ltv, fees, belowAvgPct, walk, showUnfinanceable]);
  const revision = useRef(initial?.revision);
  const applied = useRef({ profile, preferences, search });
  const pendingRequest = useRef<AbortController | null>(null);
  const fetchListings = useCallback(async (offset = 0, { refresh = false, quiet = false } = {}) => {
    // Pagination and suggestions belong to the same search. Cancel both only
    // when the user refreshes, changes the search or leaves the page.
    if (!offset) pendingRequest.current?.abort();
    const controller = (offset && pendingRequest.current) || new AbortController();
    pendingRequest.current = controller;
    // A quiet update keeps the current homes, or an unfinished search's loading state.
    setLoading(loading => !offset && (loading || !quiet));
    setUpdating(quiet);
    setLoadingMore(!!offset);
    setMoreError(false);
    if (!quiet) setFetchError(false);
    try {
      const params = new URLSearchParams(search);
      if (offset) params.set('offset', String(offset));
      if (refresh) params.set('refresh', '1');

      const url = `/api/listings/top?${params}`;
      // A quiet update must reach the server. It may follow a sign-in.
      const kept = preferences || offset || refresh || quiet ? undefined : recallAnswer<PurchasePage>(url);
      const data = kept ?? await loadPurchasePage(url, controller.signal, preferences);
      if (controller.signal.aborted) return;
      if (offset && data.revision !== revision.current) {
        void fetchListings(0, { refresh: true });
        return;
      }
      revision.current = data.revision;
      setFetchError(false);
      setNextOffset(data.nextOffset ?? null);
      setLocked(!!data.locked);
      setInventoryTotal(data.inventoryTotal ?? null);
      setListings(previous => {
        const incoming: ListingBase[] = data.listings;
        if (!offset) return incoming;
        const seen = new Set(previous.map(row => row._id));
        return [...previous, ...incoming.filter(row => !seen.has(row._id))];
      });
      if (!offset) {
        const wider = !data.listings.length && alternativeSearch(params);
        setAlternatives(wider && params.get('unfinanceable') !== 'false' ? [] : null);
        if (wider) {
          // The original page owns the count, pagination and error state.
          void loadPurchasePage(`/api/listings/top?${wider}`, controller.signal, preferences).then(extra => {
            if (!controller.signal.aborted && extra.listings.length) setAlternatives(extra.listings);
          }).catch(() => { /* Keep the original search and its recovery controls. */ });
        }
      }
    } catch {
      if (controller.signal.aborted) return;
      if (offset) {
        setMoreError(true);
        return;
      }
      setNextOffset(null);
      setAlternatives(null);
      setFetchError(true);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setUpdating(false);
        setLoadingMore(false);
      }
    }
  }, [search, preferences]);

  useEffect(() => {
    // Load immediately on entry. Group rapid changes (especially price digits)
    // into one request without delaying the input or the shareable URL.
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Private address corrections reorder the same homes, so keep those on screen.
    const reordered = applied.current.profile === profile && applied.current.preferences !== preferences;
    const delay = recallAnswer(`/api/listings/top?${search}`) ? 0 : searchDelay(applied.current.search, search);
    applied.current = { profile, preferences, search };
    if (reordered) {
      void fetchListings(0, { quiet: true });
    } else if (pendingRequest.current) {
      if (delay) {
        setLoading(true);
        timer = setTimeout(() => fetchListings(), delay);
      } else {
        void fetchListings();
      }
    } else if (initial) {
      // Load more and cleanup share a controller even for an embedded first page.
      pendingRequest.current = new AbortController();
      if (stale) void fetchListings(0, { quiet: true });
    } else {
      void fetchListings();
    }
    return () => {
      clearTimeout(timer);
      pendingRequest.current?.abort();
    };
  }, [fetchListings, initial, stale, profile, preferences, search]);

  // The shared first page holds the free homes. Load the rest once Pro is confirmed.
  useEffect(() => {
    if (pro && locked) void fetchListings(0, { quiet: true });
  }, [pro, locked, fetchListings]);

  useEffect(() => {
    if (!fetchError || loading) return;
    const reload = () => { void fetchListings(); };
    window.addEventListener('online', reload);
    return () => window.removeEventListener('online', reload);
  }, [fetchError, loading, fetchListings]);

  const { ltv: ltvShare, cash, fees: feeShare, rate: yearlyRate } = financingParams(searchParams);
  const enrichedListings = useMemo(() => listings.map(l => {
    const price = l.package_eur === undefined ? l.price_total : l.package_eur;
    if (!price) return l;
    return { ...l, customLtv: ltvShare != null, financing: buyerFinancing(price, { ltv: ltvShare, cash, fees: feeShare, rate: yearlyRate }, l.estimated_down_pct, l) };
  }), [listings, ltvShare, cash, feeShare, yearlyRate]);

  const { hidden } = useShortlist();
  const { matches: filteredListings, closest } = purchaseMatches(enrichedListings.filter(row => !hidden.includes(row._id)), filters, walk);
  // Open a suggestion with the search that found it. Keep the original
  // dashboard filters untouched so Back returns to the buyer's search.
  const suggestion = closest.find(row => row.listing._id === selectedId)?.listing;
  let linkSearch;
  if (suggestion) {
    linkSearch = paramsFromFilters(filters);
    if ('alternative' in suggestion && suggestion.alternative) linkSearch = alternativeSearch(linkSearch) ?? linkSearch;
    // The wider search drops the cash limit, but the cash still sets this home's loan, if its price is known.
    if (maxEquity && suggestion.financing) linkSearch.set('max_equity', maxEquity);
    if (walk && !walk.matches(suggestion)) linkSearch.delete('max_commute');
    if (!ltv && (suggestion.estimated_down_pct ?? 0) > 30) linkSearch.set('unfinanceable', 'true');
    const cash = ltv ? suggestion.financing?.cash_needed_eur : suggestion.estimated_equity_eur;
    if (maxEquity && cash != null && cash > Number(maxEquity)) linkSearch.delete('max_equity');
  }
  const selected = listings.find(row => row._id === selectedId);
  const houses = useHouses(filters, preloadedHouses);
  const { listings: housePhotos, onPhotoError: onHousePhotoError } = useListingPhotos(houses.homes);
  const onlyHouses = homeType === 'house';
  const failed = fetchError && !onlyHouses;
  // Apartments don't wait for the houses, but an empty result does.
  const pending = onlyHouses ? houses.pending : loading || (houses.pending && !failed && !filteredListings.length);
  const combined = mixHomes(onlyHouses ? [] : filteredListings, housePhotos, sortBy, nextOffset !== null || locked);
  const matches = pro ? combined : combined.slice(0, freeListings);
  const empty = !matches.length;
  const suggested = empty && !onlyHouses ? closest : [];
  const freeOnly = !pro && (combined.length > freeListings || (locked && !onlyHouses) || houses.total > houses.homes.length);
  const limited = freeOnly && !empty;
  const total = onlyHouses ? houses.total : inventoryTotal === null ? null : inventoryTotal + houses.total;
  const cards = empty ? suggested.map(row => ({ ...row, house: undefined })) : matches.map(card => ({ ...card, reason: undefined }));
  const shownHouses = matches.filter(card => card.house).length;
  const noInventory = !onlyHouses && empty && !listings.length && alternatives === null && !district && !walk && !sources && nextOffset === null;
  const loadMore = nextOffset !== null && !onlyHouses && (
    <div className={empty ? 'text-sm' : 'mt-8 text-center'}>
      {moreError && <p role="alert">Couldn’t load the next listings. Try again.</p>}
      <button type="button" className={empty ? undefined : 'rounded-md border border-border px-5 py-3 font-medium hover:bg-gray-50'}
        disabled={loadingMore || updating} onClick={() => fetchListings(nextOffset)}>
        {loadingMore ? 'Loading…' : `Load more listings · ${nextOffset + shownHouses}${total === null ? ' shown' : ` of ${total}`}`}
      </button>
    </div>
  );

  return (
    <main id="top" tabIndex={-1} className="purchase-page min-h-[calc(100svh-var(--nav))] bg-[var(--p-bg)] pt-8 pb-24">
      <div className="wrap">
        <header className="search-heading">
          <div className="search-title">
            <h1>Vienna apartments and houses</h1>
            <ViewSwitch view="list" />
            {!pending && !failed && !(onlyHouses && houses.failed) && <div className="result-count"><span role="status">
              {limited ? `Top ${matches.length}${total ? ' of ' + total.toLocaleString('en') : ''}`
                : `${matches.length} ${matches.length === 1 ? 'listing' : 'listings'}`}
              {suggested.length > 0 && <span className="sr-only"> · {suggested.length} alternatives below</span>}
              {loadMore && <span className="sr-only"> · {nextOffset + shownHouses}{total !== null && ` of ${total}`} ads loaded</span>}
              {updating && ' · Updating…'}
            </span>
            {limited && <a href="/mcp#access">See all with Pro</a>}</div>}
          </div>
          <div className="search-actions">
            <SaveSearchButton />
            {!onlyHouses && <>
            <button type="button" aria-label="Market overview" aria-expanded={statsOpen}
              title="Market overview" onClick={() => setStatsOpen(value => !value)}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 20v-6m5 6V7m6 13V4m5 16v-9" /></svg>
            </button>
            <button type="button" aria-label="Refresh" title="Refresh" disabled={loading} onClick={() => fetchListings(0, { refresh: true })}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 5v6h-6M20 11a8 8 0 1 0-1.6 6" />
              </svg>
            </button>
            </>}
          </div>
        </header>
        <FilterBar open={() => setFilterDrawerOpen(true)} />
        <ShortlistLink />
        {!onlyHouses && <>
        <MarkOffer />
        {profile === DEFAULT_PROFILE && <>
          {settings.failure && <p role="alert">{settings.failure}</p>}
        </>}
        {sources && <button type="button" onClick={() => update({ sources: '' })}
          className="mb-3 text-sm underline underline-offset-4">
          Show all websites
        </button>}
        {walk && <WalkLimitNotice minutes={walk.minutes} includeUnknown={walk.includeUnknown} />}

        {statsOpen && <SmartInsightsPanel listings={filteredListings} />}
        </>}
        {houses.failed && !pending && !failed && <p role="alert" className="mb-5">Couldn’t load the houses. Please try again later.</p>}

        {pending ? (
          <div role="status" className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
            <span className="sr-only">Loading...</span>
            {[1,2,3,4,5,6].map(n => <div key={n} className="rounded-xl h-80 bg-neutral-100 motion-safe:animate-pulse" />)}
          </div>
        ) : failed ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-6" data-testid="dashboard-error">
            <h2 className="text-base font-semibold text-red-900">Unable to load purchase listings</h2>
            <p className="mt-1 text-sm text-red-800">The listing service is temporarily unavailable. Try again in a moment.</p>
            <button
              type="button"
              onClick={() => fetchListings()}
              className="mt-4 rounded-md bg-red-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800"
            >
              Retry loading listings
            </button>
          </div>
        ) : noInventory ? (
          <div className="search-empty" data-testid="dashboard-empty">
            <h2>No active purchase listings</h2>
            <p>No properties with photos are available right now.</p>
            <a href="/coop">Browse co-op flats</a>
          </div>
        ) : (
          <>
            {empty && !(onlyHouses && houses.failed) && (
              <div className="search-empty" data-testid="dashboard-empty">
                <h2>{!onlyHouses && (nextOffset !== null || locked) ? 'No exact matches so far' : 'No exact matches'}</h2>
                {district && !loadMore && !locked && <p>No current homes match in the selected {district.includes(',') ? 'districts' : 'district'}.</p>}
                {onlyHouses && houses.unknown && !minEnergyClass && !commissionFree && <p>Houses have no score, year built,
                  walking time or district comparison here, so a filter on one of these hides them all.</p>}
                {loadMore ? loadMore : minEnergyClass || commissionFree ? <>
                  <p>{minEnergyClass
                    ? 'Homes without numeric heating demand are excluded.'
                    : 'Only ads that explicitly waive buyer commission qualify.'}</p>
                  <button type="button"
                    onClick={() => update(minEnergyClass ? { minEnergyClass: '' } : { commissionFree: false })}>
                    {minEnergyClass ? 'Show any energy class' : 'Remove commission filter'}
                  </button>
                </> : (
                  <button type="button" onClick={() => setFilterDrawerOpen(true)}>Adjust filters</button>
                )}
              </div>
            )}
            {suggested.length > 0 && <h2 className="closest-title">Closest matches</h2>}
            {cards.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {cards.map(({ listing, house, reason }) => house ? (
                  <article key={house.url}><HouseCard house={house} onPhotoError={onHousePhotoError} /></article>
                ) : (
                  <ListingCard key={listing._id} listing={listing} reason={reason} profile={profile}
                    onPhotoError={onPhotoError} onClick={openListing}
                    destLat={destLat ? Number(destLat) : undefined} destLon={destLon ? Number(destLon) : undefined}
                    destName={destName || undefined} />
                ))}
              </div>
            )}
            {!empty && loadMore}
            {freeOnly && <ProResults total={total} shown={matches.length || undefined} className="mt-8 rounded-lg border border-border p-5" />}
            {cards.some(({ listing }) => listing?.transit) && (
              <div className="flex flex-wrap items-baseline gap-x-3"><TransitCredit /><PlaceCredit /></div>
            )}
          </>
        )}
        {!onlyHouses && !loading && fetchError && inDistrict.length > 0 && (
          <section className="mt-6" data-testid="recent-listings" aria-labelledby="recent-listings">
            <h2 id="recent-listings" className="closest-title">Recently loaded homes</h2>
            <p className="mb-4 text-sm">These may not match your current filters.</p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {inDistrict.slice(0, 40).map(listing => (
                <ListingCard key={listing._id} listing={listing} profile={profile} onPhotoError={onPhotoError} onClick={openListing} />
              ))}
            </div>
          </section>
        )}
        {!district && !pending && <MoreHomes homeType={homeType} maxPrice={maxPrice}
          minRooms={requirements.minRooms} minArea={requirements.minArea} />}
      </div>

      {filterDrawerOpen && <FilterDrawer homeTypes onClose={() => setFilterDrawerOpen(false)} />}

      {selectedId && (
        <ListingDetail
          id={selectedId}
          search={linkSearch}
          ranking={selected?.ranking} priceWarning={selected?.price_warning} settings={settings}
          onClose={closeListing}
        />
      )}

    </main>
  );
}
