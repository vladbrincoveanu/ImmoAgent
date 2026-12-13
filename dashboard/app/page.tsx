import { purchaseStages } from '@/lib/purchase-quality';
import { ProPreview } from '@/components/ProPreview';
import { capacity, contact, monthlyEuro, pageInfo, site } from '@/lib/site';
import { getDb } from '@/lib/mongodb';
import { COLLECTIONS, ACTIVE_LISTING_QUERY } from '@/lib/listing-queries';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { ApartmentSearch } from '@/components/ApartmentSearch';
import './home.css';

export const metadata = pageInfo('/', 'Apartments for sale and co-op flats in Vienna',
  'Browse Vienna apartments for free. Get email or Telegram alerts for new co-op rentals and private transfers, and search with your AI assistant via MCP on Pro.');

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
                <h1>Find your next<br />Vienna co-op<span>.</span></h1>
                <p className="hero__lead">
                  Get new rentals and private transfers by email or Telegram.
                  Connect your AI assistant via MCP to compare rent and upfront costs.
                </p>
                <div className="hero-price"><strong>€{monthlyEuro}</strong> / month <span>{capacity} beta spots</span></div>
                <div className="hero-links">
                  <a className="pro-cta" href={mcpLink}>Explore Pro
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path d="M3 12h17m-7-7 7 7-7 7"/>
                    </svg>
                  </a>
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
                <ProPreview />
              </div>
            </div>
            <div className="free-search" id="search">
              <div>
                <h2>Search Vienna for free</h2>
                <p>{total !== null && total > 0 && <>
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
