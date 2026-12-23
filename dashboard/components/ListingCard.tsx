'use client';

import { ListingMark } from './AccountStatus';
import { purchaseWarning } from './BuyerSummary';
import { ScoreSummary, points } from './PurchaseScore';
import { DEFAULT_PROFILE } from '@/lib/profile';
import { AreaSummary } from './Neighbourhood';
import { TransitDistances } from './TransitDistances';
import { ListingPhoto, type PhotoErrorHandler } from './ListingPhoto';
import { eur } from '@/lib/financing';
import { listingSearch } from '@/lib/filters';
import { useSearch } from '@/lib/useFilters';
import { ListingBase } from '@/lib/types';
import { SOURCE_LABELS, formatPrice } from '@/lib/utils';
import { EquityBadge } from './EquityBadge';
import { ZoneVsAvgBadge } from './ZoneVsAvgBadge';
import { DealScoreBadge } from './DealScoreBadge';
import { RentYieldBadge } from './RentYieldBadge';
import { CommuteBadge } from './CommuteBadge';
import { TimeOnMarketBadge, PriceDropBadge } from './MarketBadges';
import { locationLabel } from '@/lib/location-label';
import { AddressBlock } from './AddressBlock';

interface ListingCardProps {
  listing: ListingBase & { image_url: string };
  onPhotoError: PhotoErrorHandler;
  onClick: (id: string) => void;
  destLat?: number;
  destLon?: number;
  destName?: string;
  profile?: string;
  reason?: string;
}

export function ListingCard({ listing, reason, onPhotoError, onClick, profile, destLat, destLon, destName }: ListingCardProps) {
  const search = listingSearch(useSearch(), listing.financing);
  if (listing.ranking) search.set('ranking', 'location');
  const id = (part: string) => 'home-' + listing._id + '-' + part;
  const priceWarning = listing.price_warning === 'project'
    ? 'Possible project price. Check the price for this flat.'
    : listing.price_warning === 'low'
      ? 'Price per m² is below half the district median. Check with the seller.'
      : undefined;
  const warning = [priceWarning, purchaseWarning(listing, listing.price_total)].filter(Boolean).join(' ');
  return (
    <article className="group listing-card relative isolate bg-white rounded-xl border border-[var(--rule)] overflow-hidden cursor-pointer hover:border-neutral-400 motion-safe:hover:-translate-y-0.5 transition duration-200">
      <div id={id('photo')} className="relative aspect-[16/10] overflow-hidden bg-neutral-100">
        <ListingPhoto src={listing.image_url} onPhotoError={onPhotoError}
          className="w-full h-full object-cover motion-safe:transition-transform duration-500 motion-safe:group-hover:scale-[1.03]" />
        <ListingMark id={listing._id} />
        {reason && <p className="match-reason">{reason}</p>}
      </div>
      <div className="p-5">
        <div className="flex items-center justify-between gap-2 text-sm text-neutral-600">
          <span>{SOURCE_LABELS[listing.source_enum] ?? listing.source_enum}</span>
          {listing.score != null
            ? <span className="font-medium text-neutral-900">Score {points(listing.score)}
              {listing.ranking && <> / {points(100 - listing.ranking.pending)}</>}</span>
            : profile && profile !== DEFAULT_PROFILE && <span>No profile score</span>}
        </div>
        <h2 className="font-medium text-lg leading-tight line-clamp-2 mt-2 mb-3 break-words">
          {/* The link covers the card. A plain click opens the panel here; a new tab gets the full page. */}
          <a href={'/dashboard/listings/' + listing._id + (search.size ? '?' + search : '')}
            className="after:absolute after:inset-0 after:z-10 after:rounded-xl focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--p-action)]"
            aria-describedby={['photo', 'price', 'facts'].map(id).join(' ')}
            onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onClick(listing._id);
            }}>
            {listing.title || 'Untitled'}
          </a>
        </h2>
        <div id={id('price')}>
        <p className="text-2xl font-medium tracking-tight mb-1">
          {formatPrice(listing.price_total, listing.price_is_estimated)}
        </p>
        {warning && (
          <p className="mb-2 flex items-start gap-1.5 text-sm font-medium text-[color:light-dark(#884707,#ffca84)]">
            <svg className="shrink-0 mt-0.5" width="16" height="16" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 4h.01" />
            </svg>
            {warning}
          </p>
        )}
        </div>
        {!listing.customLtv && (listing.package_eur === undefined || listing.package_eur === listing.price_total) && listing.estimated_down_pct != null && <div className="mb-2 text-sm text-neutral-600">
          Equity {' '}<EquityBadge
            downPct={listing.estimated_down_pct}
            downPctKimv={listing.estimated_down_pct_kimv}
            equityEur={listing.estimated_equity_eur}
            confidence={listing.bank_score_confidence}
          />
        </div>}

        {listing.financing && (
          <div data-testid="listing-financing" className="text-sm mb-2 tabular-nums">
            {listing.customLtv && <p className="text-neutral-600">
              {listing.financing.ltv_pct}% LTV · {eur(listing.financing.down_payment_eur)} down
            </p>}
            <p className="text-neutral-800 font-medium">
              {eur(listing.financing.monthly_payment_eur)}/mo · {eur(listing.financing.cash_needed_eur)} cash
              {listing.financing.ltv_pct === 100 && ' (fees only)'}
            </p>
          </div>
        )}

        {(listing.coordinate_source === 'exact' || listing.street_label) && (
          <AddressBlock
            address={listing.entrance_label ?? listing.street_label ?? listing.address}
            bezirk={listing.bezirk}
            coordinateSource={listing.coordinate_source}
            coordinates={listing.coordinates}
            destLat={destLat}
            destLon={destLon}
            destName={destName}
            variant="card"
          />
        )}

        <div className="flex items-center justify-between">
          <div id={id('facts')} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-neutral-600">
            {listing.area_m2 != null && <span>{listing.area_m2} m²</span>}
            {listing.rooms != null && <span>· {listing.rooms} {listing.rooms === 1 ? 'room' : 'rooms'}</span>}
            {listing.hwb_grade && <span>· HWB {listing.hwb_grade}</span>}
            {listing.commission_free && <span className="font-medium text-[var(--p-positive)]">Provisionsfrei</span>}
          </div>
          {listing.bezirk && (
            <span className="text-xs font-medium text-neutral-600 bg-[var(--color-bg)] px-1.5 py-0.5 rounded">
              {listing.bezirk}
            </span>
          )}
        </div>
        <div className="mt-3 pt-3 border-t border-neutral-200">
          {listing.ranking ? <ScoreSummary result={listing.ranking} /> : <>
            <AreaSummary profile={profile} places={listing.places} transit={listing.transit} />
            <TransitDistances transit={listing.transit} />
          </>}
        </div>
        <div className="mt-3 flex items-center gap-1 flex-wrap">
          {listing.coordinate_source === 'exact' && (
            <span className="inline-flex items-center gap-0.5 text-xs font-medium text-green-700 bg-green-50 px-1.5 py-0.5 rounded" title="Verified property entrance">
              <span className="w-1.5 h-1.5 rounded-full bg-green-500" /> Exact
            </span>
          )}
          {(listing.coordinate_source === 'street' || listing.coordinate_source === 'publisher') && (
            <span className="text-xs font-medium text-neutral-600 bg-neutral-100 px-1.5 py-0.5 rounded">
              {locationLabel[listing.coordinate_source]}
            </span>
          )}
          {listing.coordinate_source === 'landmark' && (
            <span className="inline-flex items-center gap-0.5 text-xs font-medium text-orange-700 bg-orange-50 px-1.5 py-0.5 rounded" title="Geocoded to a nearby landmark">
              <span className="w-1.5 h-1.5 rounded-full bg-orange-500" /> Landmark
            </span>
          )}
          {listing.coordinate_source === 'district' && (
            <span className="inline-flex items-center gap-0.5 text-xs font-medium text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded" title="District centroid only — address not geocodable">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-500" /> District
            </span>
          )}
          {!warning && listing.price_vs_avg_pct != null && (
            <ZoneVsAvgBadge pct={listing.price_vs_avg_pct} />
          )}
          {listing.ubahn_walk_minutes != null && (
            <span
              className={`inline-flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded ${
                listing.ubahn_walk_minutes <= 5 ? 'text-green-700 bg-green-50' :
                listing.ubahn_walk_minutes <= 10 ? 'text-yellow-700 bg-yellow-50' :
                'text-gray-600 bg-gray-50'
              }`}
              title={`~${listing.ubahn_walk_minutes} min walk to nearest U-Bahn`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#1d4ed8]" /> {listing.ubahn_walk_minutes} min walk to U-Bahn
            </span>
          )}
          <DealScoreBadge listing={listing} />
          {!warning && <RentYieldBadge area_m2={listing.area_m2} price_total={listing.price_total} bezirk={listing.bezirk} />}
          <TimeOnMarketBadge processedAt={listing.first_scraped_at ?? listing.processed_at} />
          {!warning && <PriceDropBadge priceHistory={listing.price_history} currentPrice={listing.price_total} />}
          {destLat != null && destLon != null && destName && (
            listing.coordinate_source === 'exact' && listing.coordinates
              ? <CommuteBadge lat={listing.coordinates.lat} lon={listing.coordinates.lon} destLat={destLat} destLon={destLon} destName={destName} />
              : <span className="text-xs text-neutral-600">Walk time unknown · No verified entrance</span>
          )}
        </div>
      </div>
    </article>
  );
}
