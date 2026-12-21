import { LegalLinks } from '@/components/LegalLinks';
import { cookies } from 'next/headers';
import { after } from 'next/server';
import { Suspense } from 'react';
import { ApartmentSearch } from '@/components/ApartmentSearch';
import { AreaProof } from '@/components/AreaProof';
import { ListingProof } from '@/components/ListingProof';
import { ScrollToHash } from '@/components/ScrollToHash';
import { BetaOffer } from '@/components/BetaOffer';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { CostComparison, ProPreview } from '@/components/ProPreview';
import { campaignLink } from '@/lib/campaign';
import { directory, withoutFunds } from '@/lib/coop-directory';
import { builderOfferStages, coopInventoryStages } from '@/lib/coop-query';
import { purchaseTabs } from '@/lib/default-tab-cache';
import { landingSale, purchaseCount } from '@/lib/landing-sale';
import { COLLECTIONS } from '@/lib/listing-queries';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { getDb } from '@/lib/mongodb';
import { brand, freeListings, freeMcpQueries, monthlyEuro, pageInfo, proName, site } from '@/lib/site';
import { SOURCE_LABELS } from '@/lib/utils';
import './mcp/mcp.css';
import './home.css';

export function landingMetadata(de: boolean) {
  const meta = de
    ? pageInfo('/de', 'Wohnungen in Wien | Kaufpreise und Lage vergleichen',
      `Vergleiche Kaufpreise und Lage von Wiener Wohnungen. Mit MCP kannst du ${freeMcpQueries} Abfragen zu Kaufangeboten und Preisentwicklungen kostenlos testen.`)
    : pageInfo('/', 'Vienna apartments | Compare asking prices and locations',
      `Search Vienna apartments for sale, compare asking prices and check nearby transit. Try ${freeMcpQueries} free MCP queries on listings and market trends.`);
  const image = {
    url: de ? '/immo-wien-de.png' : '/immo-wien-en.png', width: 1200, height: 630,
    alt: de ? 'Wohnungsalarm für Wien. Miete und Finanzierungsbeitrag kostenlos vergleichen.'
      : 'Vienna co-op alerts. Compare monthly rent and upfront contributions for free.',
  };
  return {
    ...meta,
    alternates: { ...meta.alternates, languages: { en: '/', 'de-AT': '/de', 'x-default': '/' } },
    openGraph: { ...meta.openGraph, locale: de ? 'de_AT' : 'en_GB', images: [image] },
    twitter: { card: 'summary_large_image' as const, images: [image] },
  };
}

// Counting each home once reads the whole market and takes seconds. Reuse the figure and refresh it hourly in the background.
async function activeListings() {
  const db = getDb();
  if (!db) return null;
  const listings = db.collection(COLLECTIONS.LISTINGS);
  return purchaseTabs.read<number>('landing-count', async () => {
    const [purchases, coops] = await Promise.all([
      purchaseCount(listings),
      listings.aggregate([...coopInventoryStages(), { $count: 'total' }], { timeoutMS: 10_000 }).next(),
    ]);
    return purchases + (coops?.total ?? 0);
  }, { revalidate: 3600, maxAgeMs: Infinity }).then(({ page }) => page).catch(() => null);
}

async function ActiveCount({ de }: { de: boolean }) {
  const count = activeListings();
  // An open response delays the jump to #compare from our emails. Finish a slow count for the next visitor.
  after(() => count);
  const total = await Promise.race([count, new Promise<null>(resolve => setTimeout(resolve, 1000, null))]);
  return total ? <span>
    <span data-testid="active-count">{total.toLocaleString(de ? 'de-AT' : 'en')}</span>{' '}
    {de ? (total === 1 ? 'Angebot' : 'Angebote') : (total === 1 ? 'active listing' : 'active listings')}
  </span> : null;
}

async function inventoryPreview() {
  const db = getDb();
  if (!db) return { flats: [], updated: undefined, home: undefined };
  const listings = db.collection(COLLECTIONS.LISTINGS);
  const [home, rows, scan] = await Promise.all([
    landingSale(listings),
    listings.aggregate([...builderOfferStages(),
      { $match: { price_total: { $gt: 0 }, own_funds: { $gte: 0 }, rooms: { $gt: 0 }, area_m2: { $gt: 0 } } },
      { $sort: { processed_at: -1, _id: -1 } }, { $limit: 24 },
      { $project: { bezirk: 1, price_total: 1, own_funds: 1, rooms: 1, area_m2: 1, bautraeger: 1 } },
    ], { timeoutMS: 2000 }).toArray().catch(() => []),
    db.collection('scan_runs').find({ ok: true, finished_at: { $type: 'date' } },
      { sort: { finished_at: -1 }, limit: 1, projection: { _id: 0, finished_at: 1 }, timeoutMS: 2000 })
      .next().catch(() => null),
  ]);
  const flats = rows.filter(row => /^1(0[1-9]|1\d|2[0-3])0$/.test(row.bezirk)
    && /^[a-f0-9]{24}$/.test(String(row._id))
    && [row.price_total, row.own_funds, row.rooms, row.area_m2].every(Number.isFinite))
    .map(row => ({ postcode: String(row.bezirk), rent: row.price_total, funds: row.own_funds,
      rooms: row.rooms, area: row.area_m2, id: String(row._id),
      provider: typeof row.bautraeger === 'string' ? row.bautraeger.trim() : '' }));
  return { flats, updated: scan?.finished_at as Date | undefined, home };
}

export type LandingProps = {
  searchParams: Promise<{ confirmed?: string; utm_source?: string | string[] }>;
};

export async function Landing({ searchParams, german: de = false }: LandingProps & { german?: boolean }) {
  const { confirmed, utm_source } = await searchParams;
  const lang = de ? 'de-AT' : 'en';
  const mcpLink = campaignLink('/mcp', utm_source);
  const contact = de ? '/legal?lang=de#contact' : '/legal#contact';
  return (
    <>
      {!de && <ConfirmBanner status={confirmed} />}
      <main id="top" tabIndex={-1} className="home" lang={lang}>
        <section className="free-search" id="search">
          <picture className="street">
            <source media="(max-width: 820px)" srcSet="/vienna-small.webp" />
            <source type="image/avif" srcSet="/vienna.avif" />
            <img src="/vienna.webp" width="1680" height="817" fetchPriority="high" alt="" />
          </picture>
          <div className="wrap">
            <h1>{de ? 'Finde dein Zuhause in Wien.' : 'Find a home in Vienna.'}</h1>
            <p className="search-promise">{de
              ? 'Vergleiche frühere Angebotspreise, schätz deine Kreditrate und prüf die Entfernung zur U-Bahn.'
              : 'See past asking prices, estimate your monthly loan payment and check the distance to the U-Bahn.'}</p>
            <div className="search-intro">
              <p>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.75" />
                </svg>
                {de ? '23 Bezirke' : '23 districts'}
                <Suspense fallback={null}><ActiveCount de={de} /></Suspense>
                <span className="search-terms">{de ? 'Kostenlos ohne Konto · Ergebnisse auf Englisch' : 'Free search · No account needed'}</span>
              </p>
              <a href={campaignLink(de ? '/' : '/de', utm_source)} hrefLang={de ? 'en' : 'de-AT'} lang={de ? 'en' : 'de-AT'}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" /><ellipse cx="12" cy="12" rx="4" ry="10" /><path d="M2 12h20"/>
                </svg>
                {de ? 'English' : 'Deutsch'}
              </a>
            </div>
            <ApartmentSearch german={de} />
          </div>
        </section>
        {/* Search must not wait for the database. */}
        <Suspense fallback={<div style={{ minHeight: '100vh' }} />}>
          <LandingDetails de={de} lang={lang} mcpLink={mcpLink} contact={contact} />
        </Suspense>
      </main>
      <footer className="home-footer" lang={lang}>
        <div className="wrap">
          <a href={mcpLink}>{de ? 'Pro und Preise' : 'Pro & pricing'}</a>
          <a href={contact}>{de ? 'Kontakt' : 'Contact'}</a>
          <LegalLinks de={de} />
          <a href="https://unsplash.com/photos/a-row-of-buildings-RenuI5e1fX4">{de ? 'Foto von Hervé Papaux auf Unsplash' : 'Photo by Hervé Papaux on Unsplash'}</a>
        </div>
      </footer>
    </>
  );
}

async function LandingDetails({ de, lang, mcpLink, contact }: { de: boolean; lang: string; mcpLink: string; contact: string }) {
  const db = getDb();
  const [{ flats, updated, home }, member, availability] = await Promise.all([
    inventoryPreview(), db && cookies().then(jar => membership(db, jar)).catch(() => null), offer(db),
  ]);
  const sourceLabel = de ? 'Nach Quelle suchen' : 'Browse by source';
  // A scan looks for new listings; it does not refresh every one, so the label names the scan.
  // A scan older than a day is no proof of freshness, so the page says nothing.
  const minutes = updated ? (Date.now() - updated.getTime()) / 60000 : Infinity;
  const relative = new Intl.RelativeTimeFormat(lang, { numeric: 'always' });
  const ago = minutes < 59.5 ? relative.format(-Math.max(1, Math.round(minutes)), 'minute')
    : minutes < 1440 && relative.format(-Math.round(minutes / 60), 'hour');
  const canBuy = availability.checkout && !!availability.remaining;
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org', '@type': 'WebApplication', name: brand,
        url: site + (de ? '/de' : '/'), applicationCategory: 'LifestyleApplication', operatingSystem: 'Any',
        description: landingMetadata(de).description, offers: [
          { '@type': 'Offer', name: de ? 'Wohnungssuche' : 'Search', price: 0, priceCurrency: 'EUR' },
          ...(canBuy ? [{ '@type': 'Offer', name: proName, price: monthlyEuro, priceCurrency: 'EUR', url: site + '/mcp' }] : []),
        ],
      }) }} />
        {home ? <ListingProof key={home.sale.id} sale={home.sale} german={de} /> : (
          <section className="wrap buyer-intro">
            <h2>{de ? 'Was kostet dich der Kauf?' : 'What would it cost to buy?'}</h2>
            <div>
              <p>{de
                ? 'Öffne ein Kaufangebot und prüf den Preisverlauf. Vergleiche den Preis pro m² mit dem Bezirk und berechne, wie viel Eigenmittel du für Kauf und Nebenkosten brauchst.'
                : 'Open a home for sale to check its asking price history. Compare the price per m² with the district average and estimate how much cash you’ll need for the down payment and fees.'}</p>
              <a href="/buyer-check">{de ? 'Kaufkosten berechnen' : 'Try the buyer calculator'}</a>
            </div>
          </section>
        )}
        <nav className="wrap listing-sources" aria-label={sourceLabel}>
          {ago && <time dateTime={updated!.toISOString()}>{de ? 'Letzte Suche nach neuen Angeboten ' : 'Last scan for new listings '}{ago}</time>}
          <span>{sourceLabel}</span>
          {['willhaben', 'derstandard', 'immo_kurier', 'wohnnet', 'findmyhome'].map(source =>
            <a key={source} href={'/dashboard?sources=' + source}>{SOURCE_LABELS[source]} <span aria-hidden="true">↗</span></a>)}
          <a href="/coop">MyGEWO <span aria-hidden="true">↗</span></a>
        </nav>
        <AreaProof home={home && { ...home.sale, transit: home.transit, places: home.places }} german={de} />
        <section id="compare" className="comparison">
          <div className="wrap">
            <CostComparison flats={flats} german={de} />
            <p className="availability-note">
              {de ? 'Zum Finanzierungsbeitrag kann eine Kaution dazukommen. Prüfe Kosten und Verfügbarkeit direkt beim Anbieter.'
                : 'You may need to pay a deposit as well as the contribution. Confirm costs and availability with the provider.'}{' '}
              <a className="beta-link" href={contact}>{de ? 'Fehler melden' : 'Report a listing error'}</a>
            </p>
            <div className="compare-links">
              <a href={de ? directory.de : directory.en}>{de ? 'Genossenschaftswohnungen nach Bezirk' : 'Co-ops by district'} <span aria-hidden="true">↗</span></a>
              <a href={de ? withoutFunds.de : withoutFunds.en}>{de ? 'Wohnungen ohne Eigenmittel' : 'Co-ops with no upfront contribution'} <span aria-hidden="true">↗</span></a>
              <a href="/coop">{de ? 'Angebote vom Bauträger' : 'Browse co-ops free'} <span aria-hidden="true">↗</span></a>
              <a href="/coop/private">{de ? 'Private Weitergaben' : 'Private transfers'} <span aria-hidden="true">↗</span></a>
              <a href="https://www.reddit.com/r/ImmoWien/comments/1yppvbk/" rel="noreferrer">
                {de ? 'Unser Beispiel aus Liesing auf r/ImmoWien' : 'Our Liesing example on r/ImmoWien'} <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>
        </section>
        <section className="wrap home-pro">
          <div>
            <h2>{de ? 'Mit KI nach Eigentumswohnungen suchen' : 'Find homes to buy with your assistant'}</h2>
            <p className="pro-lead">{de
              ? 'Vergleiche Kaufpreise, finde Preissenkungen und prüfe, ob ein Stellplatz extra kostet. Pro zeigt dir auf der Website alle Kaufangebote und umfasst Suchaufträge für Genossenschaftswohnungen.'
              : 'Compare asking prices, find price cuts and check whether parking costs extra. Pro also shows every home for sale on the website and includes co-op alerts.'}</p>
            <div className="pro-links">
              {!member && <a className="beta-link" href={mcpLink + '#connect'}>
                {de ? 'MCP kostenlos testen' : 'Try MCP for free'} · {freeMcpQueries} {de ? 'Abfragen' : 'queries'} <span aria-hidden="true">↗</span>
              </a>}
              <a className="pro-label" href={mcpLink}>
                {member ? (de ? 'MCP verbinden' : 'Connect MCP') : (de ? 'Pro im Detail (EN)' : 'Explore Pro & MCP')}
                <span aria-hidden="true">↗</span>
              </a>
            </div>
            {member ? <a className="beta-button" href="/alerts">{de ? 'Meine Suchaufträge' : 'Manage my alerts'}</a>
              : <BetaOffer {...availability} compact german={de} />}
          </div>
          <ProPreview flat={flats[0]} german={de} />
        </section>
        <section className="wrap pro-info">
          <h2>{de ? 'Häufige Fragen' : 'Common questions'}</h2>
          <div>
            <details open>
              <summary>{de ? 'Woher kommt der Preisverlauf?' : 'Where does the price history come from?'}</summary>
              <p>{de
                ? 'Wir erfassen den Angebotspreis, wenn wir das Inserat abrufen. Änderungen zwischen zwei Abrufen können fehlen. Finden wir dieselbe Wohnung auf mehreren Portalen, zeigen wir den Verlauf je Quelle. Der tatsächliche Verkaufspreis bleibt offen.'
                : 'We record asking prices when we check the ad. We may miss a change between checks. When we match the same home across sites, you can see each site’s history separately. The final sale price may differ.'}</p>
            </details>
            <details>
              <summary>{de ? 'Was kommt zur Kreditrate dazu?' : 'Which costs are separate from the loan payment?'}</summary>
              <p>{de
                ? 'Beim Kauf brauchst du Eigenmittel für die Anzahlung und die Nebenkosten. Prüfe, ob du einen Stellplatz mitkaufen musst. Vergleiche bei den laufenden Kosten die Betriebskosten, die Rücklage und den Heizwärmebedarf, soweit angegeben.'
                : 'Budget for the down payment and purchase fees. Check whether you have to buy a parking space too. For ongoing costs, look for building charges, reserve contributions and heating demand in the property details.'}{' '}
                <a className="beta-link" href="/buyer-check">{de ? 'Kosten und Unterlagen prüfen (Englisch)' : 'Check costs and documents'}</a>
              </p>
            </details>
            <details>
              <summary>{de ? 'Was zeigt mir ein Kaufangebot noch?' : 'What else can I check inside a listing?'}</summary>
              <p>{de
                ? 'Unter „Area“ findest du Haltestellen und Geschäfte in der Nähe. „Financing“ zeigt beispielhafte Bankkonditionen, geschätzte Mieteinnahmen und Rendite. Unter „Market“ kannst du ähnliche Wohnungen im Bezirk vergleichen. Die Angaben hängen vom Inserat und den verfügbaren Vergleichsdaten ab.'
                : 'Open Area for nearby stops and shops. Financing shows illustrative bank rates, estimated rental income and yield. Market compares similar flats in the district. What you see depends on the ad and the data available.'}</p>
            </details>
            <details>
              <summary>{de ? 'Welche Angebote zählt Immo-Wien?' : 'Which listings does Immo-Wien count?'}</summary>
              <p>{de
                ? 'Wir zählen Kaufangebote von Immobilienportalen, Genossenschaftswohnungen von MyGEWO und private Weitergaben auf Willhaben. Als vergeben markierte Angebote blenden wir aus.'
                : 'We count homes for sale on property sites, co-op rentals from MyGEWO and private transfers on Willhaben. We exclude listings marked as taken.'}</p>
            </details>
            <details>
              <summary>{de ? 'Was kostet die Suche?' : 'What can I do for free?'}</summary>
              <p>{de
                ? 'Du kannst ohne Anmeldung alle Genossenschaftswohnungen durchsuchen, die Karte nutzen und Suchanfragen speichern. Bei Kaufangeboten siehst du je Suche die ' + freeListings + ' besten Treffer, mit Pro alle. Im Inserat sind Preisverlauf, Kreditrechner und Bezirksvergleich kostenlos. Die Ergebnisse sind auf Englisch.'
                : 'Search all co-op rentals, use the map and save searches without an account. For homes for sale, each search shows the top ' + freeListings + ' results, and Pro shows them all. Price history, loan estimates and the district comparison inside a listing are free.'}</p>
            </details>
            <details>
              <summary>{de ? 'Was passiert, wenn im Inserat ein Betrag fehlt?' : 'What if a listing leaves out a cost?'}</summary>
              <p>{de
                ? 'Frag beim Anbieter nach, bevor du mit 0 € rechnest. Fehlt im Inserat ein Wert für deinen Suchauftrag, markieren wir den Treffer als ungeprüft.'
                : 'Ask the provider before assuming the cost is zero. If a listing leaves out a detail you filter on, the Pro alert flags it as unverified.'}</p>
            </details>
            <details>
              <summary>{de ? 'Brauche ich einen KI-Assistenten für Suchaufträge?' : 'Do I need an AI assistant for alerts?'}</summary>
              <p>{de
                ? 'Nein. E-Mail und Telegram funktionieren ohne KI. Für die Suche nach Eigentumswohnungen kannst du deinen KI-Assistenten über MCP verbinden.'
                : 'No. Alerts work by email or Telegram. You can connect an assistant through MCP to search apartments for sale and compare districts.'}{' '}
                <a className="beta-link" href={mcpLink + '#connect'}>{de ? 'MCP einrichten (Englisch)' : 'MCP setup guide'}</a>
              </p>
            </details>
          </div>
        </section>
        <ScrollToHash />
    </>
  );
}
