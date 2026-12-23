'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { buyerFinancing, financingParams } from '@/lib/financing';
import { DEFAULT_PROFILE, isValidProfile } from '@/lib/profile';
import { filtersFromParams, listingSearch, paramsFromFilters } from '@/lib/filters';
import { listingMapUrl } from '@/lib/location-label';
import { validateCoordinates, validateDistrict } from '@/lib/validators';
import type { ListingDetail as Property, PurchaseFacts } from '@/lib/types';
import type { Ranking } from '@/lib/purchase-ranking';
import { PurchaseScore } from './PurchaseScore';
import { PrivateAddress, type RankingSettingsState } from './RankingSettings';
import { ListingVisit, WatchListing } from './AccountStatus';
import { AddressBlock } from './AddressBlock';
import { BuyerSummary } from './BuyerSummary';
import { AskMuse } from './AskMuse';
import { BankFinancingPanel } from './BankFinancingPanel';
import { CommutePanel, RentPanel } from './CommuteAndRentPanel';
import { FinancingEstimate } from './FinancingEstimate';
import { InvestmentMetricsPanel } from './InvestmentMetricsPanel';
import { Neighbourhood } from './Neighbourhood';
import { NearbyMap } from './NearbyMap';
import { ListingMarket } from './ListingMarket';
import { ShareSearch } from './ShareSearch';
import { PriceHistory } from './PriceHistory';
import { providerLink, sourceLink } from '@/lib/listing-link';
import { Availability, Icon, ListingSummary, PropertyFacts, EquityDetails, LocalDistances } from './PropertyFacts';
import styles from './ListingDetail.module.css';

interface ListingDetailProps {
  id: string;
  search?: URLSearchParams;
  /** What the list already knows about this home. */
  ranking?: Ranking;
  priceWarning?: PurchaseFacts['price_warning'];
  settings?: RankingSettingsState;
  onClose: () => void;
}

export function ListingDetail({ id, onClose, search, ranking, priceWarning, settings }: ListingDetailProps) {
  const current = useSearchParams();
  const params = search ?? current;
  const profile = usePathname() === '/dashboard/map' && params.get('genossenschaft') === 'true' ? null : params.get('profile');
  const query = isValidProfile(profile) && profile !== DEFAULT_PROFILE ? '?profile=' + profile : '';
  return <PropertyDialog key={id + query} id={id} onClose={onClose} query={query} params={params}
    ranking={ranking} priceWarning={priceWarning} settings={settings} />;
}

function PropertyDialog({ id, onClose, query, params, ranking, priceWarning, settings }: ListingDetailProps & { query: string; params: URLSearchParams }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const path = usePathname();
  const fromMap = path === '/dashboard/map';
  const back = fromMap ? 'Map' : path === '/' || path === '/de' ? 'Home' : 'Dashboard';
  const [listing, setListing] = useState<Property>();
  const [failure, setFailure] = useState<'missing' | 'error'>();
  const [attempt, setAttempt] = useState(0);
  const [available, setAvailable] = useState<boolean | null>();

  // Browser Back removes the dialog. Close it while it is still in the page, so focus returns to the card.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await fetch('/api/listings/' + id + query, { signal });
        if (signal.aborted) return;
        if (response.status === 404) return setFailure('missing');
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (signal.aborted) return;
        if (data?._id !== id) throw new Error();
        setAvailable(data.url_is_valid ?? undefined);
        setListing({ ...data, bezirk: validateDistrict(String(data.bezirk ?? '')) });
      } catch {
        if (!signal.aborted) setFailure('error');
      }
    }
    void load();
    return () => controller.abort();
  }, [id, query, attempt]);

  const rental = !!listing?.is_genossenschaft || listing?.coop_kind === 'private_transfer';
  const scenario = financingParams(params);
  const price = listing?.package_eur === undefined ? listing?.price_total : listing.package_eur;
  const plan = listing && price && price > 0 && !rental
    ? buyerFinancing(price, scenario, listing.estimated_down_pct ?? undefined)
    : undefined;
  const builder = rental && listing?.coop_kind !== 'private_transfer';
  const source = builder ? providerLink(listing?.builder_url, listing?.url) : sourceLink(listing?.url);
  const address = listing?.entrance_label ?? listing?.street_label ?? listing?.address;
  const fullSearch = listingSearch(params, plan);
  if (ranking) fullSearch.set('ranking', 'location');
  const mapHref = !fromMap && listing?.coordinates && available !== false
    ? listingMapUrl(id, paramsFromFilters(filtersFromParams(params, '/dashboard'))) : undefined;
  const point = validateCoordinates(params.get('dest_lat'), params.get('dest_lon'));
  const destination = point && { ...point, name: params.get('dest_name') ?? '' };

  function close() {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-label="Property details" lang="en"
      onCancel={event => {
        if (event.target === dialog.current) close();
      }}
      onClick={event => { if (event.target === dialog.current) close(); }}>
      <div className={styles.frame}>
        <header className={styles.toolbar}>
          <button type="button" onClick={close} aria-label={'Back to ' + back.toLowerCase()}>
            <Icon path="M20 12H4m7-7-7 7 7 7" />
            <span>{back}</span>
          </button>
          {listing && available !== false && <>
            <a className={styles.fullPage} aria-label="Full page" title="Open full page" target="_blank"
              rel="noopener noreferrer" href={'/dashboard/listings/' + id + (fullSearch.size ? '?' + fullSearch : '')}>
              <Icon path="M4 5h16v14H4zM4 9h16M8 9v10" />
              <span>Full page</span>
            </a>
            <ShareSearch pathname={'/dashboard/listings/' + id} listing />
            {source && <AskMuse source={source} kind={builder ? 'coop' : rental ? 'transfer' : 'sale'}
              coopPath={builder ? '/dashboard/listings/' + id : undefined}
              district={listing.bezirk} rooms={listing.rooms} area={listing.area_m2}
              price={listing.price_is_estimated ? null : listing.price_total} />}
            {source && <a className={styles.primary} href={source} data-provider rel="noopener noreferrer" target="_blank">
              {builder ? 'Visit provider' : 'Original listing'} <Icon path="M5 19 19 5M6 5h13v13" />
            </a>}
          </>}
        </header>
        {listing && <ListingVisit id={id} />}

        {listing ? (
          <Sections summary={openArea => <ListingSummary openArea={openArea} listing={ranking ? { ...listing, score: null } : listing} rental={rental} plan={plan} />}
            sections={{
              Details: <>
                {available !== false && <WatchListing id={id} rental={rental} />}
                {!rental && <BuyerSummary facts={{ ...listing, price_warning: priceWarning }} id={id} price={listing.price_total} plan={plan} />}
                {!rental && <PriceHistory sources={listing.price_sources} />}
                <PropertyFacts listing={ranking ? { ...listing, score_breakdown: null } : listing} rental={rental} />
                {source && <Availability listing={listing} source={source} available={available} onCheck={setAvailable} />}
                {builder && !source && <p>Provider link unavailable</p>}
                {ranking && <PurchaseScore result={ranking} />}
              </>,
              Area: <>
                <AddressBlock address={address} bezirk={listing.bezirk} coordinateSource={listing.coordinate_source}
                  coordinates={listing.coordinates} destLat={destination?.lat}
                  destLon={destination?.lon} destName={destination?.name} variant="detail" />
                <NearbyMap listing={listing} mapHref={mapHref} />
                {!ranking && <Neighbourhood addressShown transit={listing.transit} places={listing.places} profile={params.get('profile')} />}
                <CommutePanel listing={listing} destination={destination} />
                {ranking && settings && <PrivateAddress settings={settings} id={id} />}
                {!ranking && <LocalDistances listing={listing} />}
              </>,
              Financing: plan && <>
                <FinancingEstimate plan={plan} />
                {plan.loan_eur > 0 && <BankFinancingPanel priceTotal={price ?? null}
                  downPaymentPct={Number((100 - plan.ltv_pct).toFixed(2))} years={plan.years} />}
                {scenario.ltv == null && price === listing.price_total && <EquityDetails listing={listing} />}
                <details className={styles.breakdown} data-testid="investor-figures">
                  <summary>Figures for renting it out</summary>
                  <RentPanel listing={listing} />
                  <InvestmentMetricsPanel priceTotal={price ?? null} areaM2={listing.area_m2}
                    bezirk={listing.bezirk} plan={plan} />
                </details>
              </>,
              Market: !rental && <ListingMarket listing={listing} />,
            }} />
        ) : failure ? (
          <div className={styles.message} role="alert">
            {failure === 'missing' ? <p>This listing is no longer available.</p> : <>
              <p>Couldn’t load the property details.</p>
              <button type="button" onClick={() => { setFailure(undefined); setAttempt(n => n + 1); }}>Try again</button>
            </>}
          </div>
        ) : (
          <div className={styles.loading} role="status"><span className="sr-only">Loading property details…</span></div>
        )}
      </div>
    </dialog>
  );
}

// These are shortcuts in one scrollable document. A reader can also just
// scroll, search for a word or tab through all the details in order.
function Sections({ summary, sections }: { summary: (openArea: () => void) => ReactNode; sections: Record<string, ReactNode> }) {
  const scroll = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const blocks = useRef<Record<string, HTMLElement | null>>({});
  const [current, setCurrent] = useState('Details');
  const labels = Object.keys(sections).filter(label => sections[label]);

  function trackSection() {
    const pane = scroll.current;
    const navigation = nav.current;
    if (!pane || !navigation) return;
    // Scroll positions can be fractional while clientHeight and scrollHeight are rounded.
    const roundingTolerance = 1;
    const start = navigation.getBoundingClientRect().bottom + roundingTolerance;
    const remaining = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
    const atEnd = pane.scrollTop > 0 && remaining <= roundingTolerance;
    let next = labels[0];
    for (const label of labels) {
      const section = blocks.current[label];
      if (section && (atEnd || section.getBoundingClientRect().top <= start)) next = label;
    }
    if (next !== current) setCurrent(next);
  }

  function jump(label: string, moveFocus: boolean) {
    const pane = scroll.current;
    const navigation = nav.current;
    const section = blocks.current[label];
    if (!pane || !navigation || !section) return;
    const offset = section.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    pane.scrollTop += offset - navigation.offsetHeight;
    if (moveFocus) section.focus({ preventScroll: true });
    setCurrent(label);
  }

  return (
    <div className={styles.scroll} ref={scroll} onScroll={trackSection}>
      {summary(() => jump('Area', true))}
      <div className={styles.content}>
        <nav className={styles.nav} aria-label="Property sections" ref={nav}>
          {labels.map(label => (
            <button key={label} type="button" aria-controls={'property-' + label} onClick={event => jump(label, event.detail === 0)}
              aria-current={current === label ? 'location' : undefined}>{label}</button>
          ))}
        </nav>
        {labels.map(label => (
          <section key={label} id={'property-' + label} tabIndex={-1} aria-label={label} ref={node => { blocks.current[label] = node; }}
            className={styles.section}>{sections[label]}</section>
        ))}
      </div>
    </div>
  );
}
