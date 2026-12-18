'use client';

import { usePhotographedListings } from '@/components/ListingPhoto';

import React, { useState, useCallback, useEffect, useMemo, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { PlaceCredit } from '@/components/Neighbourhood';
import { TransitCredit } from '@/components/TransitDistances';
import { ListingCard } from '@/components/ListingCard';
import { FilterBar } from '@/components/FilterBar';
import { FilterDrawer } from '@/components/FilterDrawer';
import { ListingDetail } from '@/components/ListingDetail';
import { SmartInsightsPanel } from '@/components/SmartInsightsPanel';
import { SaveSearchButton } from '@/components/SaveSearchButton';
import { ListingBase } from '@/lib/types';
import { financing, financingParams } from '@/lib/financing';
import { setFinancingParams, setHomeRequirements } from '@/lib/filters';
import { WalkLimitNotice } from '@/components/CommuteFilter';
import { walkLimit } from '@/lib/walk-limit';
import { useFilters, useHomeRequirements } from '@/lib/useFilters';
import { DEFAULT_PROFILE } from '@/lib/profile';

async function loadPurchasePage(url: string, signal: AbortSignal) {
  // A dropped connection can leave an HTTP 200 response with incomplete JSON.
  // Retry that read once, keeping the same filters and pagination offset.
  for (let attempt = 0; ; attempt++) {
    let retryable = true;
    try {
      const response = await fetch(url, { signal, cache: 'no-store' });
      if (!response.ok) {
        retryable = [408, 500, 502, 503, 504].includes(response.status);
        throw new Error(`Listings request failed: ${response.status}`);
      }
      const data = await response.json();
      if (data?.error || !Array.isArray(data?.listings)) throw new Error('Invalid listings response');
      return data;
    } catch (error) {
      if (signal.aborted || attempt > 0 || !retryable) throw error;
      await new Promise(resolve => setTimeout(resolve, 400));
      signal.throwIfAborted();
    }
  }
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const filters = useFilters();
  const requirements = useHomeRequirements(filters);
  const { minEnergyClass, commissionFree, sources } = requirements;
  const {
    minScore, district, sortBy, maxPrice, showUnfinanceable,
    ltv, fees, rate, maxEquity, profile, belowAvgPct,
    destName, destLat, destLon, maxCommute, includeUnknownWalk, update,
  } = filters;

  const [rows, setListings] = useState<ListingBase[]>([]);
  const { listings, onPhotoError } = usePhotographedListings(rows);
  const [inventoryTotal, setInventoryTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  const walk = useMemo(() => walkLimit(maxCommute, destLat, destLon, includeUnknownWalk),
    [maxCommute, destLat, destLon, includeUnknownWalk]);
  const clientFilter = !!walk || showUnfinanceable;
  const pendingRequest = useRef<AbortController | null>(null);
  const fetchListings = useCallback(async (offset = 0, refresh = false) => {
    pendingRequest.current?.abort();
    const controller = new AbortController();
    pendingRequest.current = controller;
    setLoading(!offset);
    setLoadingMore(!!offset);
    setMoreError(false);
    setFetchError(false);
    try {
      const params = new URLSearchParams();
      if (minScore !== '0') params.set('min_score', minScore);
      if (district) params.set('district', district);
      if (profile !== DEFAULT_PROFILE) params.set('profile', profile);
      if (maxPrice) params.set('max_price', maxPrice);
      setHomeRequirements(params, requirements);
      setFinancingParams(params, { maxEquity, ltv, fees });
      if (belowAvgPct) params.set('below_avg_pct', belowAvgPct);
      // Keep the full set of candidates for filters applied only in the browser.
      if (clientFilter) params.set('limit', '100');
      // Fill the shorter default page with homes the dashboard can display.
      if (!params.size && sortBy === 'score_desc') params.set('unfinanceable', 'false');
      params.set('sort', sortBy);
      if (offset) params.set('offset', String(offset));
      if (refresh) params.set('refresh', '1');

      const data = await loadPurchasePage(`/api/listings/top?${params}`, controller.signal);
      if (controller.signal.aborted) return;
      setNextOffset(data.nextOffset ?? null);
      setInventoryTotal(data.inventoryTotal ?? 0);
      setListings(previous => {
        const incoming: ListingBase[] = data.listings;
        if (!offset) return incoming;
        const seen = new Set(previous.map(row => row._id));
        return [...previous, ...incoming.filter(row => !seen.has(row._id))];
      });
    } catch {
      if (controller.signal.aborted) return;
      if (offset) {
        setMoreError(true);
        return;
      }
      setListings([]);
      setFetchError(true);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [minScore, district, sortBy, profile, maxPrice, requirements, maxEquity, ltv, fees, belowAvgPct, clientFilter]);

  useEffect(() => {
    // Load immediately on entry. Group rapid changes (especially price digits)
    // into one request without delaying the input or the shareable URL.
    setLoading(true);
    const timer = pendingRequest.current ? setTimeout(() => fetchListings(), 300) : undefined;
    if (timer === undefined) void fetchListings();
    return () => {
      clearTimeout(timer);
      pendingRequest.current?.abort();
    };
  }, [fetchListings]);

  useEffect(() => {
    if (!fetchError || loading) return;
    const reload = () => { void fetchListings(); };
    window.addEventListener('online', reload);
    return () => window.removeEventListener('online', reload);
  }, [fetchError, loading, fetchListings]);

  const scenario = financingParams(searchParams);
  const enrichedListings = useMemo(() => listings.map(l => {
    if (!l.price_total) return l;
    const percent = scenario.ltv ?? 100 - (l.estimated_down_pct ?? 20);
    return { ...l, customLtv: scenario.ltv != null, financing: financing(l.price_total, percent, scenario.fees, scenario.rate) };
  }), [listings, scenario.ltv, scenario.fees, scenario.rate]);

  const filteredListings = useMemo(() => {
    const maxPriceNum = maxPrice ? Number(maxPrice) : null;
    const maxEquityNum = maxEquity ? Number(maxEquity) : null;
    const belowAvgNum = belowAvgPct ? Number(belowAvgPct) : null;
    return enrichedListings.filter((l) => {
      if (maxPriceNum != null && Number.isFinite(maxPriceNum) && l.price_total != null && l.price_total > maxPriceNum) return false;
      const cash = ltv ? l.financing?.cash_needed_eur : l.estimated_equity_eur;
      if (maxEquityNum != null && Number.isFinite(maxEquityNum) && cash != null && cash > maxEquityNum) return false;
      if (
        !ltv && !showUnfinanceable &&
        l.estimated_down_pct != null &&
        l.estimated_down_pct > 30 &&
        l.bank_score_confidence !== 'low'
      ) return false;
      if (belowAvgNum != null && Number.isFinite(belowAvgNum)) {
        const lAvg = (l as ListingBase & { price_vs_avg_pct?: number | null }).price_vs_avg_pct;
        if (lAvg == null || lAvg > -belowAvgNum) return false;
      }
      return !walk || walk.matches(l);
    });
  }, [enrichedListings, maxPrice, ltv, showUnfinanceable, maxEquity, belowAvgPct, walk]);

  return (
    <main id="top" tabIndex={-1} className="purchase-page min-h-[calc(100svh-var(--nav))] bg-[var(--p-bg)] pt-8 pb-24">
      <div className="wrap">
        <header className="search-heading">
          <div className="search-title">
            <h1>Vienna apartments</h1>
            {!loading && !fetchError && <span role="status">
              {filteredListings.length} {filteredListings.length === 1 ? 'listing' : 'listings'}
              {nextOffset !== null && <span className="sr-only"> · {nextOffset} of {inventoryTotal} ads loaded</span>}
            </span>}
          </div>
          <div className="search-actions">
            <SaveSearchButton />
            <button type="button" aria-label="Market overview" aria-expanded={statsOpen}
              title="Market overview" onClick={() => setStatsOpen(value => !value)}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 20v-6m5 6V7m6 13V4m5 16v-9" /></svg>
            </button>
            <button type="button" aria-label="Refresh" title="Refresh" disabled={loading} onClick={() => fetchListings(0, true)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 5v6h-6M20 11a8 8 0 1 0-1.6 6" />
              </svg>
            </button>
          </div>
        </header>
        <FilterBar open={() => setFilterDrawerOpen(true)} />
        {sources && <button type="button" onClick={() => update({ sources: '' })}
          className="mb-3 text-sm underline underline-offset-4">
          Show all websites
        </button>}
        {walk && <WalkLimitNotice minutes={walk.minutes} includeUnknown={walk.includeUnknown} />}

        {statsOpen && <SmartInsightsPanel listings={filteredListings} />}

        {loading ? (
          <p className="text-gray-500">Loading...</p>
        ) : fetchError ? (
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
        ) : filteredListings.length === 0 ? (
          nextOffset !== null ? (
            <p className="text-muted">No matches in the listings loaded so far.</p>
          ) : listings.length === 0 ? (
            <div className="rounded-lg border border-border bg-white p-6" data-testid="dashboard-empty">
              {minEnergyClass || commissionFree ? <>
                <h2 className="text-base font-semibold text-heading">No homes match all your filters</h2>
                <p className="mt-1 text-sm text-muted">
                  {minEnergyClass
                    ? 'Homes without a confirmed HWB class are excluded.'
                    : 'Only ads that explicitly waive buyer commission qualify.'}
                </p>
                <button type="button" className="mt-4 text-sm font-medium underline underline-offset-4"
                  onClick={() => update(minEnergyClass ? { minEnergyClass: '' } : { commissionFree: false })}>
                  {minEnergyClass ? 'Show any energy class' : 'Remove commission filter'}
                </button>
              </> : <>
                <h2 className="text-base font-semibold text-heading">No active purchase listings</h2>
                <p className="mt-1 text-sm text-muted">No properties with photos match these filters right now.</p>
                <a
                  href="/coop"
                  className="mt-4 inline-flex rounded-md border border-border px-3 py-1.5 text-sm font-medium text-heading hover:bg-gray-50"
                >
                  Browse co-op flats
                </a>
              </>}
            </div>
          ) : (
            <p className="text-gray-400">All listings filtered out.</p>
          )
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredListings.map((l) => (
              <ListingCard profile={profile} onPhotoError={onPhotoError} key={l._id} listing={l} onClick={setSelectedId} destLat={destLat ? Number(destLat) : undefined} destLon={destLon ? Number(destLon) : undefined} destName={destName || undefined} />
            ))}
          </div>
        )}
        {!loading && !fetchError && nextOffset !== null && (
          <div className="mt-8 text-center">
            {moreError && <p role="alert">Couldn’t load the next listings. Try again.</p>}
            <button type="button" className="rounded-md border border-border px-5 py-3 font-medium hover:bg-gray-50"
              disabled={loadingMore} onClick={() => fetchListings(nextOffset)}>
              {loadingMore ? 'Loading…' : `Load more listings · ${nextOffset} of ${inventoryTotal}`}
            </button>
          </div>
        )}
        {!loading && !fetchError && filteredListings.some(row => row.transit) && <div className="flex flex-wrap items-baseline gap-x-3"><TransitCredit /><PlaceCredit /></div>}
      </div>

      {filterDrawerOpen && <FilterDrawer onClose={() => setFilterDrawerOpen(false)} />}

      {selectedId && (
        <ListingDetail
          id={selectedId}
          onClose={() => setSelectedId(null)}
        />
      )}

    </main>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="p-6 text-gray-500">Loading...</div>}>
      <DashboardContent />
    </Suspense>
  );
}
