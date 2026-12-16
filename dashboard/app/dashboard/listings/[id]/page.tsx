import { purchaseFacts } from '@/lib/purchase-listing-query'
import { Neighbourhood } from '@/components/Neighbourhood'
import { AddressBlock } from '@/components/AddressBlock'
import { FinancingEstimate } from '@/components/FinancingEstimate'
import { financing, financingParams, financingQuery } from '@/lib/financing'
import { listingWithArea } from '@/lib/nearby-places'
import { currentListing } from '@/lib/purchase-quality';
import { privateTransferRent } from '@/lib/coop-query';
import { cache } from 'react'
import { pageInfo } from '@/lib/site'
import { indexableListing } from '@/lib/indexable-listings'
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
  return db.collection('listings').findOne({ _id: new ObjectId(id), ...currentListing() })
})

export async function generateMetadata({ params }: Props) {
  const { id } = await params
  const listing = await getListing(id)
  const db = getDb()
  if (!listing || !db || !await db.collection('listings').findOne(
    { _id: listing._id, ...indexableListing }, { projection: { _id: 1 } }
  )) return { robots: { index: false }, alternates: null }
  return pageInfo('/dashboard/listings/' + listing._id, String(listing.title).slice(0, 100),
    `Apartment for sale in ${listing.bezirk} Vienna. ${listing.area_m2} m², asking price €${listing.price_total.toLocaleString('en-GB')}. Compare listings with ImmoScouter.`)
}

export default async function ListingDetailPage({ params, searchParams }: Props) {
  const listing = await getListing((await params).id)
  if (!listing) notFound()

  const transfer = listing.coop_kind === 'private_transfer'
  const price = transfer ? privateTransferRent(listing) : listing.price_total
  const coop = transfer || listing.is_genossenschaft
  const pin = listingWithArea(listing)
  const facts = purchaseFacts(listing)
  const query = await searchParams
  const { ltv, fees, rate } = financingParams({
    get: key => typeof query[key] === 'string' ? query[key] : null,
  })
  const estimate = ltv != null && !coop && listing.price_total > 0
    ? financing(listing.price_total, ltv, fees, rate) : undefined
  const scoreBreakdown = listing.score_breakdown || {}
  const breakdownEntries = typeof scoreBreakdown === 'object' && !Array.isArray(scoreBreakdown)
    ? Object.entries(scoreBreakdown)
    : []

  return (
    <main id="top" tabIndex={-1} className="max-w-4xl mx-auto p-6">
      <div className="bg-white rounded-lg shadow p-6">
        <h1 className="text-2xl font-bold mb-2 text-[#3D405B]">{listing.title || 'Listing'}</h1>
        <div className="mb-4">
          <AddressBlock address={pin.entrance_label ?? listing.address} bezirk={listing.bezirk} coordinateSource={pin.coordinate_source}
            coordinates={pin.coordinates} variant="detail" />
        </div>

        <div className="mb-4"><Neighbourhood transit={pin.transit} places={pin.places} profile={typeof query.profile === 'string' ? query.profile : null} /></div>
        <div className="grid grid-cols-2 gap-4 mb-6">
          <div className="p-3 bg-[#F9F7F4] rounded">
            <span className="text-sm text-[#8B8B8B]">{coop ? 'Monthly rent' : 'Price'}</span>
            <p className="font-semibold text-[#3D405B]">
              {price ? `€${price.toLocaleString()}` : coop ? 'Rent on request' : 'N/A'}
            </p>
            {facts.commission_free && <span className="text-sm font-medium text-[#21655c]">Provisionsfrei</span>}
          </div>
          <div className="p-3 bg-[#F9F7F4] rounded">
            <span className="text-sm text-[#8B8B8B]">Area</span>
            <p className="font-semibold text-[#3D405B]">
              {listing.area_m2 ? `${listing.area_m2}m²` : 'N/A'}
            </p>
          </div>
          <div className="p-3 bg-[#F9F7F4] rounded">
            <span className="text-sm text-[#8B8B8B]">Rooms</span>
            <p className="font-semibold text-[#3D405B]">
              {listing.rooms || 'N/A'}
            </p>
          </div>
          <div className="p-3 bg-[#F9F7F4] rounded">
            <span className="text-sm text-[#8B8B8B]">District</span>
            <p className="font-semibold text-[#3D405B]">
              {listing.bezirk || 'N/A'}
            </p>
          </div>
          <div className="p-3 bg-[#F9F7F4] rounded">
            <span className="text-sm text-[#8B8B8B]">{coop ? 'Upfront contribution' : 'Score'}</span>
            <p className="font-semibold text-green-600">
              {coop ? (typeof listing.own_funds === 'number' ? '€' + listing.own_funds.toLocaleString() : 'Not disclosed') : listing.score ? `${listing.score}/100` : 'N/A'}
            </p>
          </div>
          <div className="p-3 bg-[#F9F7F4] rounded">
            <span className="text-sm text-[#8B8B8B]">{facts.hwb_grade ? 'HWB class' : 'Reported energy class'}</span>
            <p className="font-semibold text-[#3D405B]">
              {facts.hwb_grade ?? (listing.energy_class || listing.hwb_value ? `${listing.energy_class || 'HWB: ' + listing.hwb_value}` : 'N/A')}
            </p>
          </div>
        </div>

        {estimate && <div className="mb-6"><FinancingEstimate plan={estimate} /></div>}

        {breakdownEntries.length > 0 && (
          <div className="mb-6">
            <h2 className="text-lg font-semibold mb-3 text-[#3D405B]">Score Breakdown</h2>
            <div className="space-y-2">
              {breakdownEntries.map(([key, data]: [string, any]) => (
                <div key={key} className="flex justify-between items-center p-2 bg-[#F9F7F4] rounded">
                  <span className="text-[#2D2D2D] capitalize">{key.replace(/_/g, ' ')}</span>
                  <div className="flex items-center gap-2">
                    <div className="w-24 h-2 bg-[#E8E4E0] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-green-500"
                        style={{ width: `${typeof data === 'object' ? (data.normalized_score || 0) : 0}%` }}
                      />
                    </div>
                    <span className="text-sm font-medium text-[#3D405B]">
                      {typeof data === 'object' ? (data.normalized_score || 0) : 0}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex gap-4">
          <a
            href={coop && listing.builder_url ? listing.builder_url : listing.url}
            target="_blank"
            rel="noopener noreferrer"
            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded transition-colors"
          >
            View on {listing.source || 'Source'}
          </a>
          <Link
            href={coop ? (transfer ? '/coop/private' : '/coop') : '/dashboard' + financingQuery(estimate)}
            className="bg-[#E8E4E0] hover:bg-[#D0CCC8] text-[#3D405B] px-4 py-2 rounded transition-colors"
          >
            {coop ? 'Back to co-ops' : 'Back to Dashboard'}
          </Link>
        </div>
      </div>
    </main>
  )
}
