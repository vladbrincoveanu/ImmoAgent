import { LegalLinks } from '@/components/LegalLinks';
import { cookies } from 'next/headers';
import { ApartmentSearch } from '@/components/ApartmentSearch';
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
import { purchaseStages } from '@/lib/purchase-quality';
import { brand, monthlyEuro, pageInfo, proName, site } from '@/lib/site';
import './mcp/mcp.css';
import './home.css';

export function landingMetadata(de: boolean) {
  const meta = de
    ? pageInfo('/de', 'Genossenschaftswohnungen in Wien | Miete und Finanzierungsbeitrag',
      `Vergleiche Miete und Finanzierungsbeitrag kostenlos. Mit ${proName} bekommst du neue Angebote und private Weitergaben per E-Mail oder Telegram.`)
    : pageInfo('/', 'Vienna co-op apartments | Compare rent and upfront costs',
      `Find a Genossenschaftswohnung in Vienna. Compare co-op rents and upfront contributions for free. ${proName} includes email and Telegram alerts and MCP access.`);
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
  if (!db) return { total: null, flats: [] };
  const listings = db.collection(COLLECTIONS.LISTINGS);
  // A slow count shouldn't replace the real examples with a fictional listing.
  const [purchases, coops, rows] = await Promise.all([
    listings.aggregate([...purchaseStages({ $and: [PHOTO_QUERY] }), { $count: 'total' }], { timeoutMS: 2000 })
      .next().then(row => row?.total ?? 0).catch(() => null),
    listings.aggregate([...coopInventoryStages(), { $count: 'total' }], { timeoutMS: 2000 })
      .next().then(row => row?.total ?? 0).catch(() => null),
    listings.aggregate([...builderOfferStages(),
      { $match: { price_total: { $gt: 0 }, own_funds: { $gte: 0 }, rooms: { $gt: 0 }, area_m2: { $gt: 0 } } },
      { $sort: { processed_at: -1, _id: -1 } }, { $limit: 24 },
      { $project: { bezirk: 1, price_total: 1, own_funds: 1, rooms: 1, area_m2: 1 } },
    ], { timeoutMS: 2000 }).toArray().catch(() => []),
  ]);
  const flats = rows.filter(row => /^1(0[1-9]|1\d|2[0-3])0$/.test(row.bezirk)
    && /^[a-f0-9]{24}$/.test(String(row._id))
    && [row.price_total, row.own_funds, row.rooms, row.area_m2].every(Number.isFinite))
    .map(row => ({ postcode: String(row.bezirk), rent: row.price_total, funds: row.own_funds,
      rooms: row.rooms, area: row.area_m2, id: String(row._id) }));
  return { total: purchases == null || coops == null ? null : purchases + coops, flats };
}

export type LandingProps = {
  searchParams: Promise<{ confirmed?: string; utm_source?: string | string[] }>;
};

export async function Landing({ searchParams, german: de = false }: LandingProps & { german?: boolean }) {
  const db = getDb();
  const [{ confirmed, utm_source }, { total, flats }, member, availability] = await Promise.all([
    searchParams, inventoryPreview(), db && cookies().then(jar => membership(db, jar)).catch(() => null), offer(db),
  ]);
  const lang = de ? 'de-AT' : 'en';
  const mcpLink = campaignLink('/mcp', utm_source);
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
        <section className="wrap free-search" id="search">
          <div className="search-intro">
            <h1>{de ? 'Wohnungen in Wien' : 'Apartments in Vienna'}</h1>
            <a href={campaignLink(de ? '/' : '/de', utm_source)} hrefLang={de ? 'en' : 'de-AT'} lang={de ? 'en' : 'de-AT'}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><ellipse cx="12" cy="12" rx="4" ry="10" /><path d="M2 12h20"/>
              </svg>
              {de ? 'English' : 'Deutsch'}
            </a>
          </div>
          <p>{de ? 'Kostenlose Suche' : 'Free search'} · {total != null && total > 0 && <>
            <span data-testid="active-count">{total.toLocaleString(lang)}</span> {de ? (total === 1 ? 'Angebot' : 'Angebote') : (total === 1 ? 'active listing' : 'active listings')} · </>
          }{de ? '23 Bezirke · Ergebnisse auf Englisch' : '23 districts'}</p>
          <ApartmentSearch german={de} />
        </section>
        <section className="hero wrap" data-enter="">
          <div className="pro-hero">
            <div className="hero-text">
              <a className="pro-label" href={mcpLink}>
                {member ? (de ? 'MCP verbinden' : 'Connect MCP') : (de ? 'Pro im Detail (EN)' : 'Explore Pro & MCP')}
                <span aria-hidden="true">↗</span>
              </a>
              <h2>{de ? <>Wohnungsalarm<br />für Wien</> : <>Vienna co-op alerts<br />for your budget</>}<span>.</span></h2>
              <p className="hero__lead">{de
                ? 'Wähle einen Bezirk und lege fest, wie hoch Miete und Finanzierungsbeitrag sein dürfen. Wir schicken dir neue Genossenschaftswohnungen und private Weitergaben per E-Mail oder Telegram.'
                : 'Choose a district and set separate limits for rent and the upfront contribution. Get new co-op listings and private transfers by email or Telegram.'}</p>
              {member ? <a className="beta-button" href="/alerts">{de ? 'Meine Suchaufträge' : 'Manage my alerts'}</a>
                : <BetaOffer {...availability} compact german={de} />}
              <div className="hero-links">
                <a href="#compare">{de ? 'Kosten vergleichen' : 'Compare costs free'} <span aria-hidden="true">↓</span></a>
              </div>
            </div>
            <div className="hero-photo">
              <picture className="street">
                <source media="(max-width: 820px)" srcSet="/vienna-small.webp" />
                <source type="image/avif" srcSet="/vienna.avif" />
                <img src="/vienna.webp" width="1680" height="817" fetchPriority="high"
                  alt={de ? 'Bunte Wohnhäuser in Wien' : 'A row of red, ochre and white apartment buildings in Vienna'} />
              </picture>
              <ProPreview flat={flats[0]} german={de} />
            </div>
          </div>
        </section>
        <section id="compare" className="comparison">
          <div className="wrap">
            <CostComparison flats={flats} german={de} />
            <div className="compare-links">
              <a href={de ? directory.de : directory.en}>{de ? 'Genossenschaftswohnungen nach Bezirk' : 'Co-ops by district'} <span aria-hidden="true">↗</span></a>
              <a href={de ? withoutFunds.de : withoutFunds.en}>{de ? 'Wohnungen ohne Eigenmittel' : 'Co-ops with no upfront contribution'} <span aria-hidden="true">↗</span></a>
              <a href="/coop">{de ? 'Angebote vom Bauträger' : 'Browse co-ops free'} <span aria-hidden="true">↗</span></a>
              <a href="/coop/private">{de ? 'Private Weitergaben' : 'Private transfers'} <span aria-hidden="true">↗</span></a>
            </div>
          </div>
        </section>
        <section className="wrap pro-info">
          <div>
            <h2>{de ? 'Was bringt mir Pro?' : 'What does Pro add?'}</h2>
            <a className="beta-link" href={member ? '/alerts' : '#access'}>{member
              ? (de ? 'Meine Suchaufträge' : 'Manage alerts')
              : canBuy ? (de ? 'Zum Abo' : 'See subscription') : (de ? 'Zur Warteliste' : 'See waitlist details')}</a>
          </div>
          <div>
            <details open>
              <summary>{de ? 'Neue Wohnungen per E-Mail oder Telegram' : 'New listings by email or Telegram'}</summary>
              <p>{de
                ? 'Lege eigene Suchaufträge für Bauträger und private Weitergaben an. Fehlt im Inserat ein Wert für deine Suche, markieren wir den Treffer als ungeprüft.'
                : 'Set up separate alerts for housing providers and private transfers. If a listing leaves out a detail you filter on, the alert flags it as unverified.'}</p>
            </details>
            <details>
              <summary>{de ? 'Mit deinem KI-Assistenten vergleichen' : 'Ask your AI assistant about listings'}</summary>
              <p>{de
                ? 'Mit MCP kannst du deinen KI-Assistenten fragen, welche Wohnungen in 1020 bis zu 900 € Miete und 10.000 € Finanzierungsbeitrag kosten. Für Suchaufträge brauchst du keine KI.'
                : 'Connect a compatible assistant through MCP and ask “Which flats in 1020 cost up to €900 a month with a contribution under €10,000?” Alerts work without an AI assistant.'}</p>
              <a className="beta-link" href={mcpLink + '#connect'}>{de ? 'MCP einrichten (Englisch)' : 'MCP setup guide'}</a>
            </details>
            <details>
              <summary>{de ? 'Was bleibt kostenlos?' : 'What stays free?'}</summary>
              <p>{de
                ? 'Du kannst Wohnungen suchen, auf der Karte ansehen und Suchanfragen speichern. Die Suche und die Detailseiten sind auf Englisch.'
                : 'Browse co-ops, private transfers and homes for sale, use the map and save searches. No payment or signup required.'}</p>
            </details>
          </div>
        </section>
      </main>
      <footer className="home-footer" lang={lang}>
        <div className="wrap">
          <a href={mcpLink}>{de ? 'Pro und Preise' : 'Pro & pricing'}</a>
          <a href={de ? '/legal?lang=de#contact' : '/legal#contact'}>{de ? 'Kontakt' : 'Contact'}</a>
          <LegalLinks de={de} />
          <a href="https://unsplash.com/photos/a-row-of-buildings-RenuI5e1fX4">{de ? 'Foto von Hervé Papaux auf Unsplash' : 'Photo by Hervé Papaux on Unsplash'}</a>
        </div>
      </footer>
    </>
  );
}
