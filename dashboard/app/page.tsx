import { purchaseStages } from '@/lib/purchase-quality';
import { Suspense } from 'react';
import { MarketExample } from '@/components/MarketExample';
import { capacity, contact, monthlyEuro, pageInfo, site } from '@/lib/site';
import './mcp/mcp.css';
import { getDb } from '@/lib/mongodb';
import { COLLECTIONS, ACTIVE_LISTING_QUERY } from '@/lib/listing-queries';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { ApartmentSearch } from '@/components/ApartmentSearch';
import './home.css';

export const metadata = pageInfo('/', 'Apartments for sale and co-op flats in Vienna',
  'Search Vienna apartments across all 23 districts for free. Compare asking prices and co-op rents, save searches, and explore property data with MCP.');

async function activeListingCount() {
  try {
    const db = getDb();
    if (!db) return null;
    const listings = db.collection(COLLECTIONS.LISTINGS);
    const [purchases, coops] = await Promise.all([
      listings.aggregate([...purchaseStages({}), { $count: 'total' }], { timeoutMS: 2000 }).next(),
      listings.countDocuments({ ...ACTIVE_LISTING_QUERY,
        $or: [{ is_genossenschaft: true }, { coop_kind: 'private_transfer' }] }, { timeoutMS: 2000 }),
    ]);
    return (purchases?.total ?? 0) + coops;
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
  const [{ confirmed, utm_source }, total] = await Promise.all([searchParams, activeListingCount()]);

  const mcpLink = typeof utm_source === 'string' && /^[a-z0-9_-]{1,48}$/i.test(utm_source)
    ? '/mcp?utm_source=' + utm_source : '/mcp';

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org', '@type': 'WebApplication', name: 'ImmoScouter',
        url: site, applicationCategory: 'LifestyleApplication', operatingSystem: 'Any',
        description: metadata.description, offers: { '@type': 'Offer', price: 0, priceCurrency: 'EUR' },
      }) }} />
      <ConfirmBanner status={confirmed} />
      <main id="top" tabIndex={-1} className="home">
        <section className="hero hero--product" data-enter="">
          <div className="wrap">
            <div className="hero-text">
              <h1>Apartments in Vienna<span>.</span></h1>
              <p className="hero__lead">
                {total !== null && total > 0 ? (
                  <><span data-testid="active-count">{total.toLocaleString('en-GB')}</span> active {total === 1 ? 'listing' : 'listings'} · </>
                ) : null}
                Search all 23 districts for apartments to buy and co-op flats to rent.
              </p>
            </div>
            <ApartmentSearch />
          </div>
          <picture className="street">
            <source media="(max-width: 820px)" srcSet="/vienna-small.webp" />
            <source type="image/avif" srcSet="/vienna.avif" />
            <img src="/vienna.webp" width="1680" height="817" fetchPriority="high"
              alt="A row of red, ochre and white apartment buildings in Vienna"
              data-source="stand-in" data-subject="Vienna apartment buildings" />
          </picture>
        </section>
        <section className="wrap beta beta-pitch" id="mcp">
          <div>
            <h2>Ask your AI about Vienna property<span>.</span></h2>
            <p className="beta-copy">Compare districts, check asking prices against similar homes and find price cuts in your own AI assistant. The web app stays free.</p>
            <p className="beta-rate"><strong>€{monthlyEuro}</strong> / month <span>·</span> {capacity} paid beta spots</p>
            <a className="beta-button" href={mcpLink}>Explore the MCP beta</a>
          </div>
          <Suspense fallback={<div className="market-sample">Comparing districts…</div>}><MarketExample /></Suspense>
        </section>
      </main>
      <footer className="home-footer">
        <div className="wrap">
          <details>
            <summary>How search works</summary>
            <p>Compare listings from Willhaben, ImmoKurier and DerStandard. Choose a buyer profile to rank homes, then check commute times and estimated mortgage payments. Co-op rentals have separate filters for monthly rent and upfront costs.</p>
          </details>
          <details>
            <summary>Plans and pricing</summary>
            <p>All web features, alerts and unlimited saved searches are free. Only the optional MCP connection costs €{monthlyEuro} per month.</p>
          </details>
          <a href={`mailto:${contact}?subject=ImmoScouter`}>{contact}</a>
          <a href="https://unsplash.com/photos/a-row-of-buildings-RenuI5e1fX4">Photo by Hervé Papaux on Unsplash</a>
        </div>
      </footer>
    </>
  );
}
