import { AskMuse } from '@/components/AskMuse'
import { FavouriteButtons } from '@/components/Favourites'
import { cookies } from 'next/headers'
import { currentAccount } from '@/lib/user'
import { buyerFacts } from '@/lib/top-listings'
import { listingAssessment, rankedPurchases } from '@/lib/ranked-purchases'
import { PurchaseScore } from '@/components/PurchaseScore'
import { buyerProfile, DEFAULT_PROFILE, profileScore } from '@/lib/profile'
import { ListingVisit, WatchListing } from '@/components/AccountStatus'
import { BuyerSummary } from '@/components/BuyerSummary'
import { PriceHistory } from '@/components/PriceHistory'
import { propertyPrices } from '@/lib/property-prices'
import { indexableCuts, recentCut } from '@/lib/price-cuts'
import { purchaseFacts } from '@/lib/purchase-listing-query'
import { conflictingHwb } from '@/lib/energy-grade'
import { Neighbourhood, PlaceCredit } from '@/components/Neighbourhood'
import { NearbyMap } from '@/components/NearbyMap'
import { TransitCredit } from '@/components/TransitDistances'
import { ShareSearch } from '@/components/ShareSearch'
import { ListingMedia } from './ListingMedia'
import { filtersFromParams, listingSearch, paramsFromFilters } from '@/lib/filters'
import { detailPhotos, listingPhoto, photoGallery } from '@/lib/listing-photo'
import { districts } from '@/lib/district-names'
import { addressSource, entranceMapUrl, listingMapUrl, locationLabel } from '@/lib/location-label'
import styles from './listing.module.css'
import { FinancingEstimate } from '@/components/FinancingEstimate'
import { buyerFinancing, financingParams, financingQuery, percent, runningCosts } from '@/lib/financing'
import { listingWithArea } from '@/lib/nearby-places'
import { currentListingById, mapSearchStages, ordinarySale } from '@/lib/purchase-quality'
import { moveInStatus } from '@/lib/purchase-tenure'
import { providerLink, sourceLink } from '@/lib/listing-link'
import { privateTransferRent } from '@/lib/coop-query'
import { comparableLabel, estimateLabel, originalShareLabel } from '@/lib/contribution'
import { lastChecked, moveInCosts, shortDate } from '@/lib/move-in-costs'
import { cache } from 'react'
import { brand, pageInfo } from '@/lib/site'
import { indexableRentals } from '@/lib/indexable-listings'
import { directory, districtPages, euros, quantity, rentalPath } from '@/lib/coop-directory'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import { getDb } from '@/lib/mongodb'
import { ObjectId } from 'mongodb'

interface Props {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const getListing = cache(async (id: string) => {
  const db = getDb()
  if (!db || !ObjectId.isValid(id)) return null
  return currentListingById(db, new ObjectId(id))
})

const getCut = cache(async (id: string) => {
  const listing = await getListing(id)
  const db = getDb()
  if (!listing || !db || listing.price_is_estimated || !listing.price_history?.length || !listingPhoto(listing)) return null
  const current = recentCut(listing)
  if (!current) return null
  try {
    const cuts = await indexableCuts(db)
    return cuts.find(cut => cut.id === String(listing._id) && cut.revision === listing.terms_revision &&
      cut.rooms === listing.rooms && cut.area === listing.area_m2 &&
      cut.price === current.price && cut.before === current.before && cut.at === current.at)
  } catch (error) {
    console.error('[listing] Price comparison unavailable', error instanceof Error ? error.name : 'unknown')
    return null
  }
})

export async function generateMetadata({ params }: Props) {
  const { id } = await params
  const listing = await getListing(id)
  const db = getDb()
  const hidden = { robots: { index: false }, alternates: null }
  if (!listing || !db) return hidden
  if (listing.is_genossenschaft || listing.coop_kind === 'private_transfer') {
    const homes = await indexableRentals(db, listing.bezirk)
    const home = homes.find(row => row.id === String(listing._id))
    if (!home) return hidden
    const place = home.street ? ' · ' + home.street : ' · ' + quantity(home.area) + ' m²'
    const title = `${quantity(home.rooms)}-Zimmer-Genossenschaftswohnung in ${home.postcode} Wien${place}`
    const contribution = home.funds === null ? home.estimatedFunds ?? home.originalFunds : euros(home.funds)
    const funds = contribution ? contribution + ' Finanzierungsbeitrag' : home.comparableFunds
      ? home.comparableFunds.amount + ' Finanzierungsbeitrag (' + home.comparableFunds.basis + ')' : 'Finanzierungsbeitrag auf Anfrage'
    return pageInfo(rentalPath(home), title,
      `${home.provider} · ${quantity(home.area)} m² · ${euros(home.rent)} Miete pro Monat · ${funds}. Details, Lage und Link zum Inserat.`)
  }
  const cut = await getCut(id)
  if (cut) return pageInfo('/dashboard/listings/' + cut.id,
    `${quantity(cut.area, 'en')} m² home for sale in ${cut.postcode} Vienna · Asking price down ${cut.pct.toFixed(1)}%`,
    `The asking price in ${cut.district} fell from ${money(cut.before)} to ${money(cut.price)} on ${shortDate(cut.at)}. Compare the price history and current ad.`)
  return { ...hidden, title: { absolute: [listing.title, listing.area_m2 && quantity(listing.area_m2) + ' m²',
    listing.bezirk && listing.bezirk + ' Wien', brand].filter(Boolean).join(' · ') } }
}

const amount = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 })
const cents = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function money(value: number) {
  return '€' + (Math.round(value * 100) % 100 ? cents : amount).format(value)
}

function yesNo(value: unknown) {
  return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : null
}

function Icon({ path }: { path: string }) {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
}

export default async function ListingDetailPage({ params, searchParams }: Props) {
  const { id } = await params
  const query = await searchParams
  const search = { get: (key: string) => typeof query[key] === 'string' ? query[key] : null }
  const highestShare = percent(search.get('max_ltv'))
  const raw = await getListing(id)
  const db = getDb()
  if (!db) throw new Error('Database unavailable')
  if (!raw) {
    if (!ObjectId.isValid(id)) notFound()
    const old = await db.collection('listings').findOne({ _id: new ObjectId(id), ...ordinarySale },
      { projection: { bezirk: 1, rooms: 1, area_m2: 1 } })
    if (!old?.bezirk) notFound()
    const similar = new URLSearchParams({ type: 'apartment', district: String(old.bezirk) })
    if (old.rooms > 0) similar.set('min_rooms', String(old.rooms))
    if (old.area_m2 > 0) similar.set('min_area', String(Math.floor(.8 * old.area_m2)))
    // The ad is gone even if the suggestions fail to load.
    const { rows } = await rankedPurchases(db, similar).catch(error => {
      console.error('Could not load similar homes', error)
      return { rows: [] }
    })
    const back = paramsFromFilters(filtersFromParams(search))
    if (highestShare != null) back.set('ltv', String(highestShare))
    return <main className="wrap py-16">
      <h1>Ad taken down or no longer available</h1>
      <p>We can no longer verify this ad.</p>
      {rows.length > 0 && <>
        <h2 className="mt-6">Similar homes in {old.bezirk} Wien</h2>
        <ul className="my-4 space-y-3">{rows.slice(0, 3).map(home =>
          <li key={home._id}><Link className="underline" href={'/dashboard/listings/' + home._id + '?' + similar}>
            {home.title} · {home.area_m2} m² · {money(home.price_total)}</Link></li>)}</ul>
      </>}
      <p className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
        {back.size > 0 && <Link className="underline" href={'/dashboard?' + back}>Back to your search</Link>}
        <Link className="underline" href={'/dashboard?' + similar}>Browse current homes</Link>
      </p>
    </main>
  }
  const assessment = raw.is_genossenschaft || raw.coop_kind === 'private_transfer' ? null :
    await listingAssessment(db, raw, { addresses: (await currentAccount(db, await cookies()))?.ranking?.addresses })
  const listing = assessment?.row ?? raw
  const ranking = assessment?.ranking
  const transfer = listing.coop_kind === 'private_transfer'
  const originalShare = transfer && listing.own_funds == null && !listing.contribution_estimate_eur
    ? originalShareLabel(listing.original_contribution_eur) : null
  const price = transfer ? privateTransferRent(listing) : listing.price_total
  const coop = transfer || listing.is_genossenschaft
  const cut = !coop && await getCut(id)
  const comparable = coop && comparableLabel(listing)
  const moveIn = coop && moveInCosts(listing)
  const checked = coop && lastChecked(listing)
  const unknown = 'Unknown. ' + (transfer ? 'Check the ad.' : 'Ask the provider.')
  const pin = listingWithArea(listing, { original: raw })
  const facts = assessment ? { ...buyerFacts(listing), ...assessment.check } : purchaseFacts(listing)
  const estimate = !coop && facts.package_eur && facts.package_eur > 0
    ? buyerFinancing(facts.package_eur, financingParams(search), listing.estimated_down_pct, listing) : undefined
  const exact = pin.coordinate_source === 'exact' ? pin.coordinates : null
  const district = districts[(Number(listing.bezirk) - 1010) / 10]
  const districtPage = districtPages.find(d => d.postcode === listing.bezirk)
  const city = listing.bezirk ? listing.bezirk + ' Wien' : ''
  const address = pin.entrance_label ?? pin.street_label ?? (typeof listing.address === 'string' ? listing.address : '')
  const street = address.replace(/,?\s*\b1\d{3}\s+Wien$/i, '').trim()
  const builder = coop && !transfer
  const headline = typeof listing.title === 'string' ? listing.title.trim() : ''
  // MyGEWO repeats the address and apartment facts in its headline. Keep long
  // editorial headlines in the details so they can't push actions off screen.
  const generated = builder && address && (listing.coop_kind === 'mygewo' || headline.startsWith(address + ' – '))
  const useHeadline = !generated && headline && headline.length <= 48
  const fallbackTitle = `${builder ? 'Co-op flat' : 'Apartment'} in ${district || 'Vienna'}`
  const title = useHeadline ? headline : street || fallbackTitle
  const location = [street && !title.includes(street) && street, city, district && !title.includes(district) && district]
    .filter(Boolean).join(' · ')
  const rentalType = transfer ? 'Private transfer' : 'Co-op rental'
  const offer = builder ? providerLink(listing.builder_url, listing.url) : sourceLink(listing.url)
  const company = typeof listing.bautraeger === 'string' ? listing.bautraeger.trim() : ''
  const provider = builder && company
  const available = coop && typeof listing.available_from === 'string' && listing.available_from.trim()
  const seen = shortDate(listing.first_scraped_at ?? listing.first_seen_at)
  const searchPlan = estimate && highestShare != null ? { ...estimate, ltv_pct: highestShare } : estimate
  const mapSearch = listingSearch(search, searchPlan)
  mapSearch.delete('max_ltv')
  if (builder) mapSearch.set('genossenschaft', 'true')
  else mapSearch.delete('genossenschaft')
  if (listing.price_on_request) mapSearch.set('include_price_on_request', 'true')
  // Keep possible reposts in the search until the map has chosen the newest.
  const candidates = builder ? { _id: listing._id } : {
    $or: [{ bezirk: listing.bezirk, area_m2: listing.area_m2 }, { url: listing.url },
      ...(listing.property_id ? [{ property_id: listing.property_id }] : [])],
  }
  const canMap = pin.coordinates && !transfer && (assessment ? !listing.is_auction && !listing.investor_only && !listing.restricted_use :
    await getDb()?.collection('listings').aggregate([
    { $match: candidates }, ...mapSearchStages(mapSearch), { $match: { _id: listing._id } }, { $project: { _id: 1 } },
  ]).next())
  const area = listing.area_m2
  const priced = Number.isFinite(price) && price > 0
  const perMetre = priced && area > 0 ? money(price / area) : null
  const features = Array.isArray(listing.special_features)
    ? listing.special_features.filter((s: unknown) => typeof s === 'string').join(' · ') : null
  const floor = listing.floor ?? listing.floor_level
  const profile = buyerProfile(coop ? null : query.profile)
  const gallery = await photoGallery(db, listing.url)
  const score = ranking ? null : profileScore(listing, profile.key)
  const scoreLabel = profile.key === DEFAULT_PROFILE ? 'Score' : profile.label + ' score'
  const details = [
    ['Listing title', !generated && !useHeadline && headline],
    ['Deposit', moveIn && (moveIn.deposit ?? unknown)],
    [transfer ? 'Payment to outgoing tenant (Ablöse)' : 'Improvements (Investitionsablöse)', moveIn && (moveIn.abloese ?? unknown)],
    ['Last checked', checked && checked.date + ' · ' + checked.source],
    ['Purchase option', builder && yesNo(listing.buyable)],
    ['Seen here since', seen],
    ['Floor', floor === 0 ? 'Ground floor' : floor ?? 'Not stated'],
    ['Lift', yesNo(listing.lift_present) ?? 'Not stated'],
    ['Kitchen included', yesNo(listing.kitchen_included)],
    ['Features', features || (listing.balcony_terrace ? 'Balcony, terrace or loggia' : null)],
    ['Outdoor space', listing.free_area_m2 > 0 && amount.format(listing.free_area_m2) + ' m²'],
    ['Parking', listing.parking],
    ['Year built', listing.year_built],
    ['Condition', listing.condition],
    ['Heating', listing.heating || listing.heating_type || 'Not stated'],
    ['Monthly bill', listing.monthly_charges_eur > 0 ? money(listing.monthly_charges_eur) : 'Not stated'],
    ['Building loan', !!facts.building_loan_eur_month && money(facts.building_loan_eur_month) + ' / month'],
    ['Operating costs', listing.betriebskosten > 0 && !(listing.monthly_charges_eur && listing.betriebskosten_estimated) &&
      (listing.betriebskosten_estimated ? 'Est. ' : '') + money(coop ? listing.betriebskosten : runningCosts(listing)) + ' / month'],
    [facts.hwb_grade ? 'HWB class' : 'Reported energy class', facts.hwb_grade || listing.energy_class],
    ['Heating demand (HWB)', conflictingHwb(listing) ? 'Conflicting figures in the ad. Check the energy certificate.' :
      listing.hwb_value > 0 && amount.format(listing.hwb_value) + ' kWh/m²/year'],
  ].filter(([, value]) => typeof value === 'number' || (typeof value === 'string' && value.trim()))
  const breakdown = !ranking && profile.key === DEFAULT_PROFILE && listing.score_breakdown
  const scores = breakdown && typeof breakdown === 'object' && !Array.isArray(breakdown)
    ? Object.entries(breakdown).flatMap(([name, data]) => {
        if (!data || typeof data !== 'object' || !('normalized_score' in data) ||
          typeof data.normalized_score !== 'number') return []
        return [{ name, score: data.normalized_score }]
      }) : []

  return (
    <main id="top" tabIndex={-1} className={styles.page} data-listing-kind={transfer ? 'transfer' : builder ? 'rental' : 'sale'}>
      <ListingVisit id={String(listing._id)} />
      <section className={styles.top} aria-label="Listing overview">
        <div className={styles.tools}>
          <Link href={'/dashboard' + (!coop && mapSearch.size ? '?' + mapSearch : '')} aria-label="Back to Dashboard">
            <Icon path="M20 12H4m7-7-7 7 7 7" /> Dashboard
          </Link>
          {offer && <AskMuse className={styles.muse} source={offer} kind={transfer ? 'transfer' : builder ? 'coop' : 'sale'}
            coopPath={builder ? '/dashboard/listings/' + listing._id : undefined}
            district={listing.bezirk} rooms={listing.rooms} area={area} price={listing.price_is_estimated ? null : price} />}
          <ShareSearch pathname={'/dashboard/listings/' + listing._id} listing search={coop ? undefined : (highestShare != null ? mapSearch : listingSearch(search, estimate)).toString()} />
        </div>
        <ListingMedia key={String(listing._id)} gallery={gallery} fallback={detailPhotos(listing)} entrance={exact} title={title} />
        <div className={styles.summary}>
          <div>
            <h1>{title}</h1>
            <div className={styles.location} data-testid="address-detail">
              {location && <span>{location}</span>}
              <span className={exact ? styles.verified : undefined}>
                {exact && <Icon path="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-13 0 3 3 5-6" />}
                {locationLabel[pin.coordinate_source]}
              </span>
            </div>
            <ul className={styles.specs} aria-label="Apartment overview">
              {listing.rooms > 0 && <li><Icon path="M4 20h16M6 20V4h12v16m-4-8h1" />
                {listing.rooms} {listing.rooms === 1 ? 'room' : 'rooms'}</li>}
              {area > 0 && <li><Icon path="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6m4 2L17 7m-5 0h5v5" />
                {amount.format(area)} m²</li>}
              {!coop && facts.hwb_grade && <li><Icon path="M13 2 4 14h7l-1 8 10-12h-7l1-8Z" />
                HWB {facts.hwb_grade}</li>}
              <li>
                <Icon path="M3 21h18M5 21V4h9v17m0-12h5v12M8.5 8h2m-2 4h2m-2 4h2" />
                {coop ? <Link href={transfer ? '/coop/private' : '/coop'} aria-label={rentalType + ' · Back to co-ops'}>
                  {rentalType}
                </Link> : 'For sale'}
              </li>
            </ul>
          </div>

          <div>
            <dl className={styles.costs}>
              <div>
                <dt>{coop ? 'Monthly rent' : listing.owner_price ? 'Owner-occupier price' : facts.guide_price ? 'Guide price' : listing.price_is_estimated ? 'Estimated price' : 'Asking price'}</dt>
                <dd>{priced ? money(price) : <span>{coop ? 'Rent on request' : 'Price on request'}</span>}</dd>
                {coop && perMetre && <dd className={styles.note}>{perMetre} per m²</dd>}
                {facts.commission_free && <dd className={styles.note}>Provisionsfrei</dd>}
              </div>
              {coop ? <div>
                <dt>Upfront contribution</dt>
                <dd>{Number.isFinite(listing.own_funds) && listing.own_funds >= 0
                  ? money(listing.own_funds) : estimateLabel(listing.contribution_estimate_eur)
                    ?? originalShare ?? comparable?.amount ?? <span>Not disclosed</span>}</dd>
                {comparable && <dd className={styles.note}>{comparable.basis}</dd>}
                {originalShare && <dd className={styles.note}>Current amount unknown</dd>}
                {moveIn && moveIn.extra && <dd className={styles.note}>{moveIn.extra}</dd>}
              </div> : perMetre && <div>
                <dt>Price per m²</dt><dd>{perMetre}</dd>
              </div>}
            </dl>
            {(!coop || provider || score != null || available || checked || seen) && <dl className={styles.facts}>
              {provider && <div>
                <dt>Provider</dt>
                <dd>{provider}</dd>
              </div>}
              {score != null && <div><dt>{scoreLabel}</dt><dd>{score}/100</dd></div>}
              {!coop && <div><dt>Move-in</dt><dd>{moveInStatus(facts)}</dd></div>}
              {(available || checked || seen) && <div>
                <dt>{available ? 'Available from' : checked ? 'Last checked' : 'Seen here since'}</dt>
                <dd>{available || (checked ? checked.date : seen)}</dd>
              </div>}
            </dl>}
            <WatchListing id={String(listing._id)} rental={!!coop} />
          </div>
        </div>
        <div className={styles.actions}>
          {builder && !offer && <p>Provider link unavailable</p>}
          {offer && <a className={styles.offer} href={offer} data-provider target="_blank" rel="noopener noreferrer">
            {builder ? 'Visit provider' : 'Original listing'} <Icon path="M5 19 19 5M6 5h13v13" />
          </a>}
          {canMap && <Link className={styles.map} href={listingMapUrl(String(listing._id), mapSearch)} aria-label="Show on map">
            <Icon path="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3Zm6-3v15m6-12v15" /> Map
          </Link>}
        </div>
      </section>

      <div className={styles.more}>
        <div className={styles.about}>
          {!coop && <FavouriteButtons id={String(listing._id)} hide={false} />}
          {!coop && <BuyerSummary facts={facts} id={String(listing._id)} price={price} plan={estimate} />}
          {cut && <section>
            <h2>Asking price down {money(cut.before - cut.price)} ({cut.pct.toFixed(1)}%)</h2>
            <p>On {shortDate(cut.at)} we recorded a change from {money(cut.before)} to {money(cut.price)}.
              The new asking price is about {money(Math.round(cut.price / cut.area))} per m².
              The final sale price is unknown.</p>
            <Link className="underline" href={'/price-cuts?district=' + cut.postcode}>Compare price cuts in {cut.district}</Link>
          </section>}
          {!coop && <PriceHistory sources={await propertyPrices(db, raw)} />}
          {details.length > 0 && <section>
            <h2>{coop ? 'Rental details' : 'Property details'}</h2>
            <dl className={styles.details}>
              {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </section>}
          {estimate && <FinancingEstimate plan={estimate} />}
          {ranking && <PurchaseScore result={ranking} />}
          {scores.length > 0 && <details className={styles.breakdown}>
            <summary>Score breakdown</summary>
            <dl className={styles.details}>
              {scores.map(({ name, score }) => <div key={name}>
                <dt className="capitalize">{name.replace(/_/g, ' ')}</dt>
                <dd><meter value={score} min="0" max="100" aria-label={name.replace(/_/g, ' ')} /> {score}</dd>
              </div>)}
            </dl>
          </details>}
        </div>
        <div className={styles.nearby}>
          <NearbyMap listing={pin} />
          <Neighbourhood transit={pin.transit} places={pin.places} roadNoise={pin.road_noise_night_db}
            profile={profile.key} detailPage />
          {exact && <a className="float-right inline-flex items-center min-h-11 text-sm underline underline-offset-4"
            data-testid="directions-link" href={entranceMapUrl(exact)} target="_blank" rel="noopener noreferrer"
            aria-label="View entrance on Google Maps">Google Maps</a>}
          {(pin.transit || pin.places || exact || pin.coordinate_source === 'street') && (
            <details className={styles.credit}>
              <summary>Map data and sources</summary>
              {exact && <p>Entrance coordinates · {exact.lat.toFixed(6)}, {exact.lon.toFixed(6)}</p>}
              {(exact || pin.coordinate_source === 'street') && (
                <a href={addressSource.href}>
                  {addressSource.label}
                </a>
              )}
              {pin.transit && <TransitCredit />}
              {pin.places && <PlaceCredit />}
            </details>
          )}
        </div>
      </div>
      {coop && <>
        <a className={styles.related} href={districtPage?.paths.en ?? directory.en}>
          Compare co-ops in {districtPage?.name ?? 'Vienna'} ↗
        </a>
        <a className={styles.related} lang="de-AT" href={districtPage?.paths.de ?? directory.de}>
          Genossenschaftswohnungen in {districtPage ? districtPage.postcode + ' Wien' : 'Wien'} vergleichen ↗
        </a>
      </>}
    </main>
  )
}
