import { getDb } from '@/lib/mongodb';
import { COLLECTIONS, ACTIVE_LISTING_QUERY } from '@/lib/listing-queries';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { ApartmentSearch } from '@/components/ApartmentSearch';
import './home.css';

async function activeListingCount() {
  try {
    const db = getDb();
    if (!db) return null;
    return await db.collection(COLLECTIONS.LISTINGS)
      .countDocuments(ACTIVE_LISTING_QUERY, { timeoutMS: 2000 });
  } catch {
    // Search remains usable even if the optional count times out.
    return null;
  }
}

export default async function LandingPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmed?: string }>;
}) {
  const [{ confirmed }, total] = await Promise.all([searchParams, activeListingCount()]);

  return (
    <>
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
      </main>
      <footer className="home-footer">
        <div className="wrap">
          <details>
            <summary>How search works</summary>
            <p>Compare listings from Willhaben, ImmoKurier and DerStandard. Choose a buyer profile to rank homes, then check commute times and estimated mortgage payments. Co-op rentals have separate filters for monthly rent and upfront costs.</p>
          </details>
          <details>
            <summary>Plans and pricing</summary>
            <p>Browsing, maps and alerts are free. Save up to three searches for free or get unlimited saved searches with Pro for €19 per month.</p>
          </details>
          <a href="https://unsplash.com/photos/a-row-of-buildings-RenuI5e1fX4">Photo by Hervé Papaux on Unsplash</a>
        </div>
      </footer>
    </>
  );
}
