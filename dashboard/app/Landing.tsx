import { LegalLinks } from '@/components/LegalLinks';
import { unstable_cache } from 'next/cache';
import { cookies } from 'next/headers';
import { Suspense } from 'react';
import { preload } from 'react-dom';
import { Arrow, Included } from '@/components/Arrow';
import { AreaProof } from '@/components/AreaProof';
import { ListingProof } from '@/components/ListingProof';
import { ScrollToHash } from '@/components/ScrollToHash';
import { BetaOffer } from '@/components/BetaOffer';
import { BudgetMap } from '@/components/BudgetMap';
import { ConfirmBanner } from '@/components/ConfirmBanner';
import { FreshPage } from '@/components/FreshPage';
import { HomeCoopSearch } from '@/components/HomeCoopSearch';
import { LastScan } from '@/components/LastScan';
import { CostComparison, ProPreview } from '@/components/ProPreview';
import type { BudgetCounts } from '@/lib/budget-steps';
import { campaignLink } from '@/lib/campaign';
import { directory, withoutFunds } from '@/lib/coop-directory';
import { landingTag } from '@/lib/default-tab-cache';
import { budgetCounts, sharedCounts } from '@/lib/landing-budget';
import { landingDetails, sharedDetails } from '@/lib/landing-details';
import { onVps } from '@/lib/hosting';
import { membership } from '@/lib/mcp/alert-access';
import { offer } from '@/lib/mcp/billing';
import { getDb } from '@/lib/mongodb';
import { brand, freeListings, freeMcpQueries, monthlyEuro, pageInfo, proName, site } from '@/lib/site';
import { SOURCE_LABELS } from '@/lib/utils';
import './mcp/mcp.css';
import './home.css';

export function landingMetadata(de: boolean) {
  const meta = de
    ? pageInfo('/de', 'Wohnung kaufen in Wien | Angebote nach Budget und Bezirk',
      'Stell dein Budget ein und sieh, wie viele Wohnungen in jedem Wiener Bezirk angeboten werden. Mit Preisverlauf, Eigenkapital und Kreditrate, kostenlos und ohne Konto.')
    : pageInfo('/', 'Vienna apartments for sale and co-op flats by budget',
      'See how many Vienna homes fit your budget in each district, with past asking prices and loan costs. Compare co-op flats and get free email alerts.');
  const image = {
    url: de ? '/immo-wien-de.png' : '/immo-wien-en.png', width: 1200, height: 630,
    alt: de ? 'Karte der 23 Wiener Bezirke mit der Frage: Wo in Wien kaufst du für 400.000 €?'
      : 'Map of Vienna’s 23 districts with the question: Where can you buy in Vienna for €400,000?',
  };
  return {
    ...meta,
    alternates: { ...meta.alternates, languages: { en: '/', 'de-AT': '/de', 'x-default': '/' } },
    openGraph: { ...meta.openGraph, locale: de ? 'de_AT' : 'en_GB', images: [image] },
    twitter: { card: 'summary_large_image' as const, images: [image] },
  };
}

export type LandingProps = {
  searchParams: Promise<{ confirmed?: string; utm_source?: string | string[] }>;
};

// A page without homes is replaced after a minute, so it is fine when there is no better one to keep: in a build,
// and on our own server for the first page after a start. On Vercel, another server may have made an earlier page.
const made = new Set<boolean>();
const hasLastPage = (german: boolean) => process.env.NEXT_PHASE !== 'phase-production-build' && (!onVps || made.has(german));

// Most visitors get one page from the edge. next.config.js sends signed-in visitors, campaign links and alert
// confirmations to a page that is built for them. A failed read keeps the last good page.
export async function SharedLanding({ german = false }: { german?: boolean }) {
  const db = getDb();
  const keep = hasLastPage(german);
  // Next clears a page by the tags of the data in it.
  await unstable_cache(async () => null, [landingTag], { revalidate: 60, tags: [landingTag] })();
  const counts = db && await sharedCounts(db, keep);
  made.add(german);
  return <LandingPage counts={counts} german={german} shared={{ keep }} />;
}

export async function Landing({ searchParams, german: de = false }: LandingProps & { german?: boolean }) {
  const db = getDb();
  // Read these first. They keep a build from prerendering the page and counting the whole market.
  const { confirmed, utm_source } = await searchParams;
  const counts = db && await budgetCounts(db);
  return <LandingPage counts={counts} german={de} confirmed={confirmed} utm_source={utm_source} />;
}

function LandingPage({ counts, german: de = false, shared, confirmed, utm_source }: {
  counts: BudgetCounts | null; german?: boolean; shared?: { keep: boolean }; confirmed?: string; utm_source?: string | string[];
}) {
  preload('/vienna-districts.geojson', { as: 'fetch', crossOrigin: 'anonymous' });
  const lang = de ? 'de-AT' : 'en';
  const mcpLink = campaignLink('/mcp', utm_source);
  const contact = de ? '/legal?lang=de#contact' : '/legal#contact';
  return (
    <>
      <ConfirmBanner status={confirmed} german={de} />
      <main id="top" tabIndex={-1} className="home" lang={lang}>
        <BudgetMap counts={counts} german={de}>
          <span>{de ? `Kostenlos ohne Konto: die ${freeListings} besten Treffer je Suche · Ergebnisse auf Englisch` : `Free without an account: the top ${freeListings} homes per search`}</span>
          <a href={campaignLink(de ? '/' : '/de', utm_source)} hrefLang={de ? 'en' : 'de-AT'} lang={de ? 'en' : 'de-AT'}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <circle cx="12" cy="12" r="10" /><ellipse cx="12" cy="12" rx="4" ry="10" /><path d="M2 12h20"/>
            </svg>
            {de ? 'English' : 'Deutsch'}
          </a>
        </BudgetMap>
        {/* Search must not wait for these sections. */}
        <Suspense fallback={<div style={{ minHeight: '100vh' }} />}>
          <LandingDetails de={de} lang={lang} mcpLink={mcpLink} contact={contact} shared={shared} />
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

async function LandingDetails({ de, lang, mcpLink, contact, shared }: { de: boolean; lang: string; mcpLink: string; contact: string; shared?: { keep: boolean } }) {
  const db = getDb();
  const [{ flats, updated, home }, member, availability] = await Promise.all([
    db ? (shared ? sharedDetails(db, shared.keep) : landingDetails(db)) : { flats: [], updated: undefined, home: undefined },
    !shared && db && cookies().then(jar => membership(db, jar)).catch(() => null), offer(db),
  ]);
  const sourceLabel = de ? 'Nach Quelle suchen' : 'Browse by source';
  // A scan looks for new listings; it does not refresh every one, so the label names the scan.
  const plans: { href: string; name: string; free?: true | string }[] = de ? [
    { href: '/dashboard', name: 'Suche, Karte und gespeicherte Suchen', free: true },
    { href: '/dashboard', name: 'Alle Kaufangebote einer Suche', free: `Top ${freeListings}` },
    { href: '#example', name: 'Preisverlauf, Eigenkapital und Kreditrate', free: true },
    { href: '#area', name: 'Haltestellen, Geschäfte und Schulen in der Nähe', free: true },
    { href: mcpLink, name: 'Fragen über deinen KI-Assistenten', free: `${freeMcpQueries} Abfragen` },
    { href: '/dashboard/taken', name: 'Preissenkungen und Angebotsdauer nach Bezirk und Makler' },
    { href: '/alerts', name: 'Suchaufträge für Genossenschaftswohnungen', free: '1 per Mail' },
  ] : [
    { href: '/dashboard', name: 'Search, map and saved searches', free: true },
    { href: '/dashboard', name: 'Every home for sale in a search', free: `Top ${freeListings}` },
    { href: '#example', name: 'Price history, cash needed and loan payment', free: true },
    { href: '#area', name: 'Nearby stops, shops and schools', free: true },
    { href: mcpLink, name: 'Questions through your AI assistant', free: `${freeMcpQueries} queries` },
    { href: '/dashboard/taken', name: 'Price cuts and time online by district and agency' },
    { href: '/alerts', name: 'Co-op alerts by email or Telegram', free: '1 by email' },
  ];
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
        <nav className="wrap listing-sources" aria-label={sourceLabel}>
          {updated && <LastScan at={new Date(updated).toISOString()} german={de} />}
          <span>{sourceLabel}</span>
          {['willhaben', 'immo_kurier', 'wohnnet', 'findmyhome'].map(source =>
            <a key={source} href={'/dashboard?sources=' + source}>{SOURCE_LABELS[source]} <Arrow /></a>)}
          <a href="/coop">MyGEWO <Arrow /></a>
          <a className="report-error" href={contact}>{de ? 'Fehler melden' : 'Report a listing error'}</a>
        </nav>
        {home ? <ListingProof key={home.sale.id} sale={home.sale} german={de} /> : (
          <section className="wrap buyer-intro">
            <h2>{de ? 'Was kostet dich der Kauf?' : 'What would it cost to buy?'}</h2>
            <div>
              <p>{de
                ? 'Öffne ein Kaufangebot und prüf den Preisverlauf. Vergleiche den Angebotspreis pro m² mit dem mittleren Angebotspreis (Median) im Bezirk und berechne, wie viel Eigenmittel du für Kauf und Nebenkosten brauchst.'
                : 'Open a home for sale to check its asking price history. Compare the price per m² with the district median asking price and estimate how much cash you’ll need for the down payment and fees.'}</p>
              <a href="/buyer-check">{de ? 'Kaufkosten berechnen' : 'Try the buyer calculator'}</a>
            </div>
          </section>
        )}
        <AreaProof home={home && { ...home.sale, transit: home.transit, places: home.places }} german={de} />
        <section className="wrap home-pro">
          <div>
            <h2>{de ? 'Mit KI nach Eigentumswohnungen suchen' : 'Find homes to buy with your assistant'}</h2>
            <p className="pro-lead">{de
              ? 'Vergleiche Kaufpreise, finde Preissenkungen und prüfe, ob ein Stellplatz extra kostet. Dein Assistent verbindet sich über MCP, zum Beispiel Claude Code oder Codex.'
              : 'Compare asking prices, find price cuts and check whether parking costs extra. Your assistant connects through MCP, for example Claude Code or Codex.'}</p>
            <ProPreview flat={flats[0]} german={de} />
          </div>
          <div>
            <table className="plans">
              <caption className="sr-only">{de ? 'Was kostenlos ist und was Pro dazu bringt' : 'What is free and what Pro adds'}</caption>
              <thead><tr>
                <th scope="col">{de ? 'Funktion' : 'Feature'}</th>
                <th scope="col">{de ? 'Kostenlos' : 'Free'}</th><th scope="col">Pro</th>
              </tr></thead>
              <tbody>{plans.map(({ href, name, free }) => <tr key={name}>
                <th scope="row"><a href={href}>{name}</a></th>
                <td>{free === true ? <Included de={de} /> : free || <span className="sr-only">{de ? 'Nein' : 'No'}</span>}</td>
                <td><Included de={de} /></td>
              </tr>)}</tbody>
            </table>
            <div className="pro-links">
              {!member && <a className="beta-link" href={mcpLink + '#connect'}>
                {de ? 'Mit deinem Assistenten testen' : 'Try it with your assistant'} · {freeMcpQueries} {de ? 'Abfragen' : 'queries'} <Arrow />
              </a>}
              <a className="pro-label" href={mcpLink}>
                {member ? (de ? 'Assistenten verbinden' : 'Connect your assistant') : (de ? 'Pro im Detail (EN)' : 'Explore Pro')}
                <Arrow />
              </a>
            </div>
            {member ? <a className="beta-button" href="/alerts">{de ? 'Meine Suchaufträge' : 'Manage my alerts'}</a>
              : <BetaOffer {...availability} compact german={de} />}
          </div>
        </section>
        <section id="compare" className="comparison">
          <div className="wrap">
            <div className="coop-lead">
              <h2>{de ? 'Lieber eine Genossenschaft mieten?' : 'Renting a co-op instead?'}</h2>
              <HomeCoopSearch german={de} />
            </div>
            <CostComparison flats={flats} german={de} />
            <p className="availability-note">
              {de ? 'Zum Finanzierungsbeitrag kann eine Kaution dazukommen. Prüfe Kosten und Verfügbarkeit direkt beim Anbieter.'
                : 'You may need to pay a deposit as well as the contribution. Confirm costs and availability with the provider.'}
            </p>
            <div className="compare-links">
              <a href={de ? directory.de : directory.en}>{de ? 'Genossenschaftswohnungen nach Bezirk' : 'Co-ops by district'} <Arrow /></a>
              <a href={de ? withoutFunds.de : withoutFunds.en}>{de ? 'Wohnungen ohne Eigenmittel' : 'Co-ops with no upfront contribution'} <Arrow /></a>
              <a href="/coop">{de ? 'Angebote vom Bauträger' : 'Browse co-ops free'} <Arrow /></a>
              <a href="/coop/private">{de ? 'Private Weitergaben' : 'Private transfers'} <Arrow /></a>
              <a href="https://www.reddit.com/r/ImmoWien/comments/1yppvbk/" rel="noreferrer">
                {de ? 'Unser Beispiel aus Liesing auf r/ImmoWien' : 'Our Liesing example on r/ImmoWien'} <Arrow external />
              </a>
            </div>
          </div>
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
                ? 'Unter „Area“ findest du Haltestellen und Geschäfte in der Nähe. „Financing“ zeigt beispielhafte Bankkonditionen und die geschätzte Monatsrate. Unter „Market“ kannst du ähnliche Wohnungen im Bezirk vergleichen. Die Angaben hängen vom Inserat und den verfügbaren Vergleichsdaten ab.'
                : 'Open Area for nearby stops and shops. Financing shows illustrative bank rates and an estimated monthly payment. Market compares similar flats in the district. What you see depends on the ad and the data available.'}</p>
            </details>
            <details>
              <summary>{de ? 'Welche Wohnungen zählt die Karte?' : 'Which homes does the map count?'}</summary>
              <p>{de
                ? 'Die Karte zählt Wohnungen mit Foto und Kaufpreis. Erkennen wir dieselbe Wohnung auf mehreren Portalen, zählt sie einmal. Reservierte und vergebene Angebote, vermietete Wohnungen und Baurechtsgründe lassen wir weg. Musst du einen Stellplatz mitkaufen und steht sein Preis im Inserat, rechnen wir ihn dazu.'
                : 'The map counts homes with a photo and an asking price. When we recognise the same home on several sites, it counts once. We leave out reserved and taken homes, let homes and leased land. If you have to buy a parking space and the ad gives its price, we add it before comparing with your budget.'}</p>
            </details>
            <details>
              <summary>{de ? 'Was kostet die Suche?' : 'What can I do for free?'}</summary>
              <p>{de
                ? 'Du kannst ohne Anmeldung alle Genossenschaftswohnungen durchsuchen, die Karte nutzen und Suchanfragen speichern. Ein Alarm für Genossenschaftswohnungen per E-Mail ist kostenlos. Bei Kaufangeboten siehst du je Suche die ' + freeListings + ' besten Treffer, mit Pro alle. Im Inserat sind Preisverlauf, Kreditrechner und Bezirksvergleich kostenlos. Die Ergebnisse sind auf Englisch.'
                : 'Search all co-op rentals, use the map and save searches without an account. One co-op alert by email is free too. For homes for sale, each search shows the top ' + freeListings + ' results, and Pro shows them all. Price history, loan estimates and the district comparison inside a listing are free.'}</p>
            </details>
            <details>
              <summary>{de ? 'Was passiert, wenn im Inserat ein Betrag fehlt?' : 'What if a listing leaves out a cost?'}</summary>
              <p>{de
                ? 'Frag beim Anbieter nach, bevor du mit 0 € rechnest. Fehlt im Inserat ein Wert für deinen Suchauftrag, markieren wir den Treffer als ungeprüft.'
                : 'Ask the provider before assuming the cost is zero. If a listing leaves out a detail you filter on, the alert flags it as unverified.'}</p>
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
        <section className="home-close">
          <picture>
            <source media="(max-width: 820px)" srcSet="/vienna-small.webp" />
            <source type="image/avif" srcSet="/vienna.avif" />
            <img src="/vienna.webp" width="1680" height="817" loading="lazy" alt="" />
          </picture>
          <div className="wrap">
            <h2>{de ? 'Welche Bezirke passen zu deinem Budget?' : 'Which districts fit your budget?'}</h2>
            <p>{de ? 'Stell den Betrag ein und sieh dir die Wohnungen an. Dafür brauchst du kein Konto.'
              : 'Set the amount and look through the homes. You don’t need an account.'}</p>
            <a href="#search">{de ? 'Budget einstellen' : 'Set my budget'}</a>
          </div>
        </section>
        <ScrollToHash />
        {shared && <FreshPage at={Date.now()} />}
    </>
  );
}
