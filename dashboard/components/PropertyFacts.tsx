import { observePurchaseInvalidation } from '@/lib/dashboard-snapshot';
import { buyerProfile, DEFAULT_PROFILE } from '@/lib/profile';
import { useRef, useState } from 'react';
import { districts } from '@/lib/district-names';
import { eur, runningCosts, type Financing } from '@/lib/financing';
import { detailPhotos } from '@/lib/listing-photo';
import { locationLabel } from '@/lib/location-label';
import type { ListingDetail as Property } from '@/lib/types';
import { formatPrice } from '@/lib/utils';
import { comparableLabel, estimateLabel, originalShareLabel } from '@/lib/contribution';
import { lastChecked, moveInCosts } from '@/lib/move-in-costs';
import { moveInStatus } from '@/lib/purchase-tenure';
import { GalleryControls, ListingPhoto, useGallery } from './ListingPhoto';
import { PriceDropBadge, TimeOnMarketBadge } from './MarketBadges';
import styles from './ListingDetail.module.css';

export function Icon({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
  );
}

function Photo({ gallery, fallback, title }: { gallery: string[]; fallback: string[]; title: string }) {
  const viewer = useRef<HTMLDialogElement>(null);
  const { src, swipe, onPhotoError, ...controls } = useGallery(gallery, fallback);
  if (!src) return null;
  return (
    <>
      <div className="relative" {...swipe}>
        <button className={styles.photo} type="button" aria-label="Enlarge photo"
          aria-haspopup="dialog" onClick={() => viewer.current?.showModal()}>
          <ListingPhoto src={src} loading="eager" onPhotoError={onPhotoError} />
          <span><Icon path="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5" /></span>
        </button>
        <GalleryControls {...controls} />
      </div>
      <dialog className={styles.viewer} ref={viewer} aria-label="Property photo" {...swipe}
        onKeyDown={event => {
          if (controls.count > 1 && event.key === 'ArrowLeft') controls.step(-1);
          if (controls.count > 1 && event.key === 'ArrowRight') controls.step(1);
          // WebKit can tab into the details behind the photo. Stay on the controls here.
          if (event.key === 'Tab') {
            event.preventDefault();
            const buttons = [...event.currentTarget.querySelectorAll('button')];
            const current = buttons.findIndex(button => button === document.activeElement);
            buttons.at((current + (event.shiftKey ? -1 : 1)) % buttons.length)?.focus();
          }
        }}
        onClick={event => { if (event.target === viewer.current) viewer.current?.close(); }}>
        <img src={src} alt={title} referrerPolicy="no-referrer" />
        <button type="button" aria-label="Close photo" onClick={() => viewer.current?.close()}>
          <Icon path="m6 6 12 12M6 18 18 6" />
        </button>
        <GalleryControls {...controls} />
      </dialog>
    </>
  );
}

type FactsProps = { listing: Property; rental: boolean };

export function ListingSummary({ listing, rental, plan, openArea }: FactsProps & { plan?: Financing; openArea: () => void }) {
  const { price_total: price, rooms, area_m2: area, score, bezirk, image_url, minio_image_path } = listing;
  const profile = buyerProfile(listing.profile);
  const title = listing.title || listing.entrance_label || listing.address || 'Apartment in Vienna';
  const district = bezirk ? districts[(Number(bezirk) - 1010) / 10] : null;
  const place = listing.entrance_label || listing.street_label || [bezirk, district].filter(Boolean).join(' ');
  const priced = price != null && price > 0;
  const comparable = rental ? comparableLabel(listing) : null;
  const extra = rental ? moveInCosts(listing).extra : null;
  const checked = rental ? lastChecked(listing) : null;
  return (
    <div className={styles.summary}>
      <Photo gallery={listing.photos ?? []} fallback={detailPhotos({ image_url, minio_image_path })} title={title} />
      <div className={styles.intro}>
        <div className={styles.price}>
          <strong>{priced ? formatPrice(price) : rental ? 'Rent on request' : 'Price on request'}</strong>
          {priced && rental && <span>/ month</span>}
          {listing.price_is_estimated && priced && <span>Estimated</span>}
          {listing.guide_price && priced && <span>Guide price</span>}
          {priced && !rental && area != null && area > 0 && <span>{eur(price / area)} / m²</span>}
          {priced && !rental && <PriceDropBadge priceHistory={listing.price_history} currentPrice={price} />}
        </div>
        <ul className={styles.specs} aria-label="Key facts">
          {area != null && area > 0 && <li><Icon path="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5M8 16l8-8M8 12v4h4m0-8h4v4" />{area} m²</li>}
          {rooms != null && rooms > 0 && <li><Icon path="M3 21h18M6 21V3h12v18m-4-9h1" />{rooms} {rooms === 1 ? 'room' : 'rooms'}</li>}
          {!rental && listing.hwb_grade && <li><Icon path="M13 2 4 14h7l-1 8 10-12h-7l1-8Z" />HWB {listing.hwb_grade}</li>}
          {score != null && <li><Icon path="M3 19V5m0 14h18M8 15v-4m5 4V6m5 9V9" />{profile.key === DEFAULT_PROFILE ? 'Score' : profile.label + ' score'} {score}</li>}
        </ul>
        <h2>{title}</h2>
        <p className={styles.place}>
          <Icon path="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
          {place && place + ' · '}{locationLabel[listing.coordinate_source] ?? locationLabel.none}
        </p>
        {listing.coordinates && <button type="button" onClick={openArea} aria-controls="property-Area"
          className="inline-flex items-center gap-2 min-h-11 text-sm font-medium underline underline-offset-4">
          <Icon path="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3Zm6-3v15m6-12v15" />
          Map &amp; nearby
        </button>}
        {plan && <dl className={styles.estimate}>
          <div><dt>Est. monthly total</dt><dd>{eur(plan.monthly_total_eur)} <span>/ mo</span></dd></div>
          <div><dt>Cash needed</dt><dd>{eur(plan.cash_needed_eur)}</dd></div>
        </dl>}
        {rental && <dl className={styles.estimate}>
          <div><dt>Upfront contribution</dt><dd>{listing.own_funds != null && listing.own_funds >= 0
            ? formatPrice(listing.own_funds) : estimateLabel(listing.contribution_estimate_eur)
              ?? originalShareLabel(listing.original_contribution_eur) ?? comparable?.amount ?? 'Not disclosed'}
            {comparable && <span><br />{comparable.basis}</span>}
            {extra && <span><br />{extra}</span>}</dd></div>
          {checked && <div><dt>Last checked</dt><dd>{checked.date}</dd></div>}
          {listing.available_from && <div><dt>Available from</dt><dd>{listing.available_from}</dd></div>}
        </dl>}
      </div>
    </div>
  );
}

export function Availability({ listing, source, available, onCheck }: {
  listing: Property;
  source: string;
  available: boolean | null | undefined;
  onCheck: (value: boolean | null) => void;
}) {
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    try {
      const response = await fetch('/api/listings/' + listing._id + '/check', { method: 'POST' });
      await observePurchaseInvalidation(response);
      if (response.status === 404) return onCheck(false);
      if (!response.ok) throw new Error();
      const { url_is_valid } = await response.json();
      onCheck(typeof url_is_valid === 'boolean' ? url_is_valid : null);
    } catch {
      onCheck(null);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className={styles.source}>
      <div>
        <strong>{new URL(source).hostname.replace(/^www\./, '')}</strong>
        <TimeOnMarketBadge firstSeen={listing.first_scraped_at} />
      </div>
      {available !== false && <button type="button" onClick={check} disabled={checking}>
        <Icon path="M3 11a9 9 0 0 1 15-6l3 3m0-5v5h-5m5 5a9 9 0 0 1-15 6l-3-3m0 5v-5h5" />
        {checking ? 'Checking…' : available === undefined ? 'Check availability' : 'Check again'}
      </button>}
      <p role="status" data-available={available}>
        {available === undefined ? '' : available === null ? 'Couldn’t confirm availability.' :
          available ? 'Original listing available' : 'Original listing unavailable'}
      </p>
    </div>
  );
}

export function Facts({ rows }: { rows: [string, unknown][] }) {
  return <dl className={styles.facts}>
    {rows.map(([name, value]) => {
      const display = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;
      if (!(typeof display === 'string' && display.trim()) && typeof display !== 'number') return null;
      return <div key={name}><dt>{name}</dt><dd>{display}</dd></div>;
    })}
  </dl>;
}

function ScoringFactors({ scores }: { scores: Property['score_breakdown'] }) {
  const factors = Object.entries(scores ?? {}).flatMap(([name, value]) => {
    const points = value && typeof value === 'object' && 'normalized_score' in value
      ? value.normalized_score : value;
    return typeof points === 'number' && Number.isFinite(points)
      ? [{ label: name.replace(/_/g, ' '), points }] : [];
  });
  if (!factors.length) return null;
  return (
    <details className={styles.breakdown}>
      <summary>Scoring factors</summary>
      <dl>
        {factors.map(({ label, points }) =>
          <div key={label}>
            <dt>{label}</dt>
            <dd><meter aria-label={label} min={0} max={100} value={points} /> {points}</dd>
          </div>)}
      </dl>
    </details>
  );
}

export function PropertyFacts({ listing, rental }: FactsProps) {
  const floor = listing.floor ?? listing.floor_level;
  const features = Array.isArray(listing.special_features) ? listing.special_features.filter(f => typeof f === 'string') : [];
  const energyClass = listing.hwb_grade;
  const missing = rental ? null : 'Not stated';
  return (
    <>
      <h3>{rental ? 'Rental details' : 'Apartment'}</h3>
      <Facts rows={[
        ['Listing type', listing.coop_kind === 'private_transfer' ? 'Private transfer' : rental ? 'Co-op rental' : 'For sale'],
        ['Provider', rental && listing.coop_kind !== 'private_transfer' ? listing.bautraeger : null],
        ['Move-in', !rental ? moveInStatus(listing) : null],
        ['Commission', listing.commission_free ? 'Provisionsfrei' : null],
        ['Monthly bill', listing.monthly_charges_eur ? formatPrice(listing.monthly_charges_eur) : missing],
        ['Operating costs', listing.betriebskosten != null && listing.betriebskosten > 0
          && !(listing.betriebskosten_estimated && listing.monthly_charges_eur)
          ? (listing.betriebskosten_estimated ? 'Est. ' : '') + formatPrice(rental ? listing.betriebskosten : runningCosts(listing)) + ' / month' : null],
        ['Building loan', listing.building_loan_eur_month ? formatPrice(listing.building_loan_eur_month) + ' / month' : null],
        ['Monthly reserve', listing.ruecklage_eur_month != null && listing.ruecklage_eur_month > 0 ? formatPrice(listing.ruecklage_eur_month) : null],
        ['Floor', floor === 0 ? 'Ground floor' : floor ?? missing],
        ['Lift', listing.lift_present ?? missing], ['Year built', listing.year_built], ['Condition', listing.condition ?? listing.building_condition],
        ['Flooring', listing.floor_surface], ['Kitchen included', listing.kitchen_included],
        ['Balcony or terrace', listing.balcony_terrace == null ? null : Boolean(listing.balcony_terrace)], ['Outdoor space', listing.free_area_m2 ? listing.free_area_m2 + ' m²' : null],
        ['Parking', listing.parking], ['Features', features.join(' · ')],
      ]} />
      {(!rental || energyClass || listing.heating || listing.heating_type || listing.energy_carrier || !!listing.hwb_value || !!listing.fgee_value) && <>
        <h3>Heating and energy</h3>
        <Facts rows={[
          ['Heating', listing.heating || listing.heating_type || missing], ['Energy source', listing.energy_carrier],
          ['HWB comparison band', energyClass],
          ['Heating demand (HWB)', listing.hwb_value ? listing.hwb_value + ' kWh/m²/year' : null],
          ['Energy performance (fGEE)', listing.fgee_value],
        ]} />
      </>}
      {buyerProfile(listing.profile).key === DEFAULT_PROFILE && <ScoringFactors scores={listing.score_breakdown} />}
    </>
  );
}

export function LocalDistances({ listing }: { listing: Property }) {
  const rows: [string, unknown][] = [];
  for (const [key, value] of Object.entries(listing.infrastructure_distances ?? {})) {
    const label = key.replace(/_/g, ' ');
    if (value && typeof value === 'object') {
      // The publisher reports upper bounds, e.g. “Schule <250m”.
      if (value.distance_m != null) rows.push([label, '< ' + value.distance_m + ' m']);
    } else if (value != null) rows.push([label, value]);
  }
  if (listing.ubahn_walk_minutes != null) rows.unshift(['Walk to U-Bahn', listing.ubahn_walk_minutes + ' min']);
  return rows.length ? <><h3>Local distances</h3><Facts rows={rows} /></> : null;
}

export function EquityDetails({ listing }: { listing: Property }) {
  if (listing.estimated_down_pct == null) return null;
  return (
    <details className={styles.breakdown}>
      <summary>Estimated equity requirements</summary>
      <Facts rows={[
        ['Standard (80% LTV)', Math.round(listing.estimated_down_pct) + '%' +
          (listing.estimated_equity_eur != null ? ' · ' + eur(listing.estimated_equity_eur) : '')],
        ['KIM-V (90% LTV)', listing.estimated_down_pct_kimv != null ? Math.round(listing.estimated_down_pct_kimv) + '%' : null],
        ['Estimated lending value', listing.belehnungswert_factor != null ? Math.round(listing.belehnungswert_factor * 100) + '% of asking' : null],
        ['Confidence', listing.bank_score_confidence],
        ['HWB comparison band', listing.hwb_grade],
        ['HWB', listing.hwb_value],
      ]} />
    </details>
  );
}
