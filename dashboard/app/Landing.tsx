import { LegalLinks } from '@/components/LegalLinks';
import { cookies } from 'next/headers';
import { ApartmentSearch } from '@/components/ApartmentSearch';
import { AreaProof, type AreaHome } from '@/components/AreaProof';
import { BetaOffer } from '@/components/BetaOffer';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { CostComparison, ProPreview } from '@/components/ProPreview';
import { campaignLink } from '@/lib/campaign';
import { directory, withoutFunds } from '@/lib/coop-directory';
import { builderOfferStages, coopInventoryStages } from '@/lib/coop-query';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { COLLECTIONS } from '@/lib/listing-queries';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { getDb } from '@/lib/mongodb';
import { listingWithArea } from '@/lib/nearby-places';
import { currentPurchase, purchaseStages } from '@/lib/purchase-quality';
import { brand, monthlyEuro, pageInfo, proName, site } from '@/lib/site';
import { SOURCE_LABELS } from '@/lib/utils';
import './mcp/mcp.css';
import './home.css';

export function landingMetadata(de: boolean) {
  const meta = de
    ? pageInfo('/de', 'Genossenschaftswohnungen in Wien | Miete und Finanzierungsbeitrag',
      `Vergleiche Miete und Finanzierungsbeitrag kostenlos. Mit ${proName} bekommst du neue Angebote und private Weitergaben per E-Mail oder Telegram.`)
    : pageInfo('/', 'Vienna co-op apartments | Compare rent and upfront costs',
      `Compare Vienna co-op rents and upfront contributions for free on the web or via MCP. ${proName} includes all MCP results and email or Telegram alerts.`);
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

async function inventoryPreview() {
  const db = getDb();
  if (!db) return { total: null, flats: [], updated: undefined, home: undefined };
  const listings = db.collection(COLLECTIONS.LISTINGS);
  // A slow count shouldn't replace the real examples with a fictional listing.
  const [purchases, coops, rows, scan, sales] = await Promise.all([
    listings.aggregate([...purchaseStages({ $and: [PHOTO_QUERY] }), { $count: 'total' }], { timeoutMS: 2000 })
      .next().then(row => row?.total ?? 0).catch(() => null),
    listings.aggregate([...coopInventoryStages(), { $count: 'total' }], { timeoutMS: 2000 })
      .next().then(row => row?.total ?? 0).catch(() => null),
    listings.aggregate([...builderOfferStages(),
      { $match: { price_total: { $gt: 0 }, own_funds: { $gte: 0 }, rooms: { $gt: 0 }, area_m2: { $gt: 0 } } },
      { $sort: { processed_at: -1, _id: -1 } }, { $limit: 24 },
      { $project: { bezirk: 1, price_total: 1, own_funds: 1, rooms: 1, area_m2: 1, bautraeger: 1 } },
    ], { timeoutMS: 2000 }).toArray().catch(() => []),
    db.collection('scan_runs').find({ ok: true, finished_at: { $type: 'date' } },
      { sort: { finished_at: -1 }, limit: 1, projection: { _id: 0, finished_at: 1 }, timeoutMS: 2000 })
      .next().catch(() => null),
    listings.find({ $and: [currentPurchase(), PHOTO_QUERY,
      { price_total: { $gt: 0 }, rooms: { $gt: 0 }, area_m2: { $gt: 0 }, address: { $type: 'string' } }] },
    // Newest ids first: the id index finds 40 recent homes without sorting the whole market.
    { sort: { _id: -1 }, limit: 40, timeoutMS: 2000,
      projection: { bezirk: 1, address: 1, title: 1, coordinates: 1, coordinate_source: 1, price_total: 1, rooms: 1, area_m2: 1 } })
      .toArray().catch(() => []),
  ]);
  // Only a verified entrance has distances worth quoting on the front page.
  let home: AreaHome | undefined;
  for (const row of sales) {
    const { coordinate_source, entrance_label, transit, places } = listingWithArea(row, { map: true });
    if (coordinate_source !== 'exact' || !entrance_label || !transit || !places?.supermarket) continue;
    home = { id: String(row._id), label: entrance_label, rooms: row.rooms, area: row.area_m2, price: row.price_total, transit, places };
    break;
  }
  const flats = rows.filter(row => /^1(0[1-9]|1\d|2[0-3])0$/.test(row.bezirk)
    && /^[a-f0-9]{24}$/.test(String(row._id))
    && [row.price_total, row.own_funds, row.rooms, row.area_m2].every(Number.isFinite))
    .map(row => ({ postcode: String(row.bezirk), rent: row.price_total, funds: row.own_funds,
      rooms: row.rooms, area: row.area_m2, id: String(row._id),
      provider: typeof row.bautraeger === 'string' ? row.bautraeger.trim() : '' }));
  return { total: purchases == null || coops == null ? null : purchases + coops, flats,
    updated: scan?.finished_at as Date | undefined, home };
}

export type LandingProps = {
  searchParams: Promise<{ confirmed?: string; utm_source?: string | string[] }>;
};

export async function Landing({ searchParams, german: de = false }: LandingProps & { german?: boolean }) {
  const db = getDb();
  const [{ confirmed, utm_source }, { total, flats, updated, home }, member, availability] = await Promise.all([
    searchParams, inventoryPreview(), db && cookies().then(jar => membership(db, jar)).catch(() => null), offer(db),
  ]);
  const lang = de ? 'de-AT' : 'en';
  const mcpLink = campaignLink('/mcp', utm_source);
  const sourceLabel = de ? 'Nach Quelle suchen' : 'Browse by source';
  // A scan looks for new listings; it does not refresh every one, so the label names the scan.
  // A scan older than a day is no proof of freshness, so the page says nothing.
  const minutes = updated ? (Date.now() - updated.getTime()) / 60000 : Infinity;
  const relative = new Intl.RelativeTimeFormat(lang, { numeric: 'always' });
  const ago = minutes < 59.5 ? relative.format(-Math.max(1, Math.round(minutes)), 'minute')
    : minutes < 1440 && relative.format(-Math.round(minutes / 60), 'hour');
  const contact = de ? '/legal?lang=de#contact' : '/legal#contact';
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
      {!de && <ConfirmBanner status={confirmed} />}
      <main id="top" tabIndex={-1} className="home" lang={lang}>
        <section className="free-search" id="search">
          <picture className="street">
            <source media="(max-width: 820px)" srcSet="/vienna-small.webp" />
            <source type="image/avif" srcSet="/vienna.avif" />
            <img src="/vienna.webp" width="1680" height="817" fetchPriority="high" alt="" />
          </picture>
          <div className="wrap">
            <div className="search-intro">
              <p>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.75" />
                </svg>
                {de ? '23 Bezirke' : '23 districts'}
                {total != null && total > 0 && <span>
                  <span data-testid="active-count">{total.toLocaleString(lang)}</span>{' '}
                  {de ? (total === 1 ? 'Angebot' : 'Angebote') : (total === 1 ? 'active listing' : 'active listings')}
                </span>}
              </p>
              <a href={campaignLink(de ? '/' : '/de', utm_source)} hrefLang={de ? 'en' : 'de-AT'} lang={de ? 'en' : 'de-AT'}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" /><ellipse cx="12" cy="12" rx="4" ry="10" /><path d="M2 12h20"/>
                </svg>
                {de ? 'English' : 'Deutsch'}
              </a>
            </div>
            <h1>{de ? <>Finde eine Wohnung in Wien <br />und sieh, was rundherum liegt.</>
              : <>Find a Vienna apartment <br />and see what’s around it.</>}</h1>
            <p className="search-terms">{de ? 'Kostenlos ohne Konto · Ergebnisse auf Englisch' : 'Free search · No account needed'}</p>
            <ApartmentSearch german={de} />
          </div>
        </section>
        <nav className="wrap listing-sources" aria-label={sourceLabel}>
          {ago && <time dateTime={updated!.toISOString()}>{de ? 'Letzte Suche nach neuen Angeboten ' : 'Last scan for new listings '}{ago}</time>}
          <span>{sourceLabel}</span>
          {['willhaben', 'derstandard', 'immo_kurier', 'wohnnet', 'findmyhome'].map(source =>
            <a key={source} href={'/dashboard?sources=' + source}>{SOURCE_LABELS[source]} <span aria-hidden="true">↗</span></a>)}
          <a href="/coop">MyGEWO <span aria-hidden="true">↗</span></a>
        </nav>
        <AreaProof home={home} german={de} />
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
              {!member && <a href={mcpLink + '#connect'}>{de ? 'MCP kostenlos testen' : 'Try MCP for free'} <span aria-hidden="true">↗</span></a>}
              <a href="https://www.reddit.com/r/ImmoWien/comments/1yppvbk/" rel="noreferrer">
                {de ? 'Unser Beispiel aus Liesing auf r/ImmoWien' : 'Our Liesing example on r/ImmoWien'} <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>
        </section>
        <section className="wrap home-pro">
          <div>
            <a className="pro-label" href={mcpLink}>
              {member ? (de ? 'MCP verbinden' : 'Connect MCP') : (de ? 'Pro im Detail (EN)' : 'Explore Pro & MCP')}
              <span aria-hidden="true">↗</span>
            </a>
            <h2>{de ? 'Wohnungsalarm für dein Budget' : 'Get co-op alerts for your budget'}</h2>
            <p className="pro-lead">{de
              ? 'Lege für Genossenschaftswohnungen eigene Grenzen für Miete und Finanzierungsbeitrag fest. Immo-Wien Pro schickt dir neue Angebote von Bauträgern und private Weitergaben per E-Mail oder Telegram.'
              : 'Set separate limits for monthly rent and the upfront contribution. Immo-Wien Pro sends new provider listings and private transfers by email or Telegram.'}</p>
            {member ? <a className="beta-button" href="/alerts">{de ? 'Meine Suchaufträge' : 'Manage my alerts'}</a>
              : <BetaOffer {...availability} compact german={de} />}
          </div>
          <ProPreview flat={flats[0]} german={de} />
        </section>
        <section className="wrap pro-info">
          <h2>{de ? 'Häufige Fragen' : 'Common questions'}</h2>
          <div>
            <details open>
              <summary>{de ? 'Welche Angebote zählt Immo-Wien?' : 'Which listings does Immo-Wien count?'}</summary>
              <p>{de
                ? 'Wir zählen Kaufangebote von Immobilienportalen, Genossenschaftswohnungen von MyGEWO und private Weitergaben auf Willhaben. Als vergeben markierte Angebote blenden wir aus.'
                : 'We count homes for sale on property sites, co-op rentals from MyGEWO and private transfers on Willhaben. We exclude listings marked as taken.'}</p>
            </details>
            <details>
              <summary>{de ? 'Was kostet die Suche?' : 'What can I do for free?'}</summary>
              <p>{de
                ? 'Du kannst ohne Anmeldung Wohnungen suchen, auf der Karte ansehen und Suchanfragen speichern. Die Suche und die Detailseiten sind auf Englisch.'
                : 'Browse listings, use the map and save searches without signing up or paying.'}</p>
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
                ? 'Nein. E-Mail und Telegram funktionieren ohne KI. Mit MCP kannst du kostenlos nach Genossenschaftswohnungen suchen. Pro zeigt dir alle Treffer und vergleicht die Bezirke.'
                : 'No. Alerts work by email or Telegram. Your assistant can search co-ops for free through MCP. Pro lets you see all matches and compare districts.'}{' '}
                <a className="beta-link" href={mcpLink + '#connect'}>{de ? 'MCP einrichten (Englisch)' : 'MCP setup guide'}</a>
              </p>
            </details>
          </div>
        </section>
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
