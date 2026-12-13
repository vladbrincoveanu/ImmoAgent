import { purchaseStages } from '@/lib/purchase-quality';
import { ProPreview } from '@/components/ProPreview';
import { cookies } from 'next/headers';
import { BetaOffer } from '@/components/BetaOffer';
import { coopBaseQuery, privateCoopQuery } from '@/lib/coop-query';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { memberReservation } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { contact, monthlyEuro, pageInfo, site } from '@/lib/site';
import { getDb } from '@/lib/mongodb';
import { COLLECTIONS } from '@/lib/listing-queries';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { ApartmentSearch } from '@/components/ApartmentSearch';
import './mcp/mcp.css';
import './home.css';

export const metadata = pageInfo('/', 'Vienna co-op alerts and apartments for sale',
  'Find a Genossenschaftswohnung in Vienna. Browse co-ops and private transfers for free. Pro sends new matches by email or Telegram and gives your AI assistant MCP access.');

async function inventoryPreview() {
  try {
    const db = getDb();
    if (!db) return null;
    const listings = db.collection(COLLECTIONS.LISTINGS);
    const [purchases, coops, flat] = await Promise.all([
      listings.aggregate([...purchaseStages({ $and: [PHOTO_QUERY] }), { $count: 'total' }], { timeoutMS: 2000 }).next(),
      listings.countDocuments({ $and: [PHOTO_QUERY, { $or: [coopBaseQuery(), privateCoopQuery()] }] }, { timeoutMS: 2000 }),
      listings.findOne({ ...coopBaseQuery(), $and: [PHOTO_QUERY], price_total: { $gt: 0 },
        own_funds: { $gte: 0 }, rooms: { $gt: 0 }, area_m2: { $gt: 0 } }, {
        sort: { processed_at: -1, _id: -1 }, timeoutMS: 2000,
        projection: { bezirk: 1, price_total: 1, own_funds: 1, rooms: 1, area_m2: 1 },
      }),
    ]);
    const example = flat && /^1(0[1-9]|1\d|2[0-3])0$/.test(flat.bezirk)
      && [flat.price_total, flat.own_funds, flat.rooms, flat.area_m2].every(Number.isFinite)
      ? { postcode: flat.bezirk, rent: flat.price_total, funds: flat.own_funds,
          rooms: flat.rooms, area: flat.area_m2, id: String(flat._id) } : null;
    return { total: (purchases?.total ?? 0) + coops, example };
  } catch {
    // Search remains usable even if the optional count times out.
    return null;
  }
}

export default async function LandingPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmed?: string; utm_source?: string }>;
}) {
  const db = getDb();
  const [{ confirmed, utm_source }, preview, member] = await Promise.all([
    searchParams, inventoryPreview(), db && memberReservation(db, await cookies()).catch(() => null),
  ]);
  const availability = !member && await offer(db);
  const total = preview?.total;

  const mcpLink = typeof utm_source === 'string' && /^[a-z0-9_-]{1,48}$/i.test(utm_source)
    ? '/mcp?utm_source=' + utm_source : '/mcp';

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org', '@type': 'WebApplication', name: 'ImmoScouter',
        url: site, applicationCategory: 'LifestyleApplication', operatingSystem: 'Any',
        description: metadata.description, offers: [
          { '@type': 'Offer', name: 'Search', price: 0, priceCurrency: 'EUR' },
          { '@type': 'Offer', name: 'ImmoScouter Pro monthly subscription', price: monthlyEuro, priceCurrency: 'EUR', url: site + '/mcp' },
        ],
      }) }} />
      <ConfirmBanner status={confirmed} />
      <main id="top" tabIndex={-1} className="home">
        <section className="hero" data-enter="">
          <div className="wrap">
            <div className="pro-hero">
              <div className="hero-text">
                <p className="pro-label">ImmoScouter Pro</p>
                <h1>Get Vienna<br />co-op alerts<span>.</span></h1>
                <p className="hero__lead">
                  Pick your districts and budget. Get new co-op rentals and private transfers
                  by email or Telegram. Compare rent and upfront costs with your AI assistant via MCP.
                </p>
                {availability ? <BetaOffer {...availability} compact /> :
                  <a className="beta-button" href="/alerts">Manage my alerts</a>}
                <div className="hero-links">
                  <a href={mcpLink}>{member ? 'Connect MCP' : 'Explore Pro'}</a>
                  <a href="/coop">Browse co-ops free</a>
                </div>
              </div>
              <div className="hero-photo">
                <picture className="street">
                  <source media="(max-width: 820px)" srcSet="/vienna-small.webp" />
                  <source type="image/avif" srcSet="/vienna.avif" />
                  <img src="/vienna.webp" width="1680" height="817" fetchPriority="high"
                    alt="A row of red, ochre and white apartment buildings in Vienna" />
                </picture>
                <ProPreview flat={preview?.example} />
              </div>
            </div>
            <div className="free-search" id="search">
              <div>
                <h2>Search Vienna for free</h2>
                <p>{total != null && total > 0 && <>
                  <span data-testid="active-count">{total.toLocaleString('en-GB')}</span> active {total === 1 ? 'listing' : 'listings'} · </>
                }23 districts</p>
              </div>
              <ApartmentSearch />
            </div>
          </div>
        </section>
      </main>
      <footer className="closing home-footer">
        <div className="wrap">
          <details>
            <summary>How search works</summary>
            <p>Compare listings from Willhaben, ImmoKurier and DerStandard. Choose a buyer profile to rank homes, then check commute times and estimated mortgage payments. Co-op rentals have separate filters for monthly rent and upfront costs.</p>
          </details>
          <details>
            <summary>Plans and pricing</summary>
            <p>Browse the map, compare listings and save searches for free. Pro includes co-op alerts and MCP access for €{monthlyEuro} per month.</p>
          </details>
          <a href={`mailto:${contact}?subject=ImmoScouter`}>{contact}</a>
          <a href="https://unsplash.com/photos/a-row-of-buildings-RenuI5e1fX4">Photo by Hervé Papaux on Unsplash</a>
        </div>
      </footer>
    </>
  );
}
