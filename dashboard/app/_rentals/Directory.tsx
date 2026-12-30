import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { FreeAlert } from '@/components/FreeAlert';
import { ShareSearch } from '@/components/ShareSearch';
import { directory, districtPages, euros, populatedDistricts, rentalPath, withoutFunds, type Language, type Rental } from '@/lib/coop-directory';
import { indexableRentals } from '@/lib/indexable-listings';
import { getDb } from '@/lib/mongodb';
import { membership } from '@/lib/mcp/alert-access';
import { pageInfo, site } from '@/lib/site';
import { campaignLink } from '@/lib/campaign';
import { AlertLink, RentalResults } from './RentalResults';
import '../mcp/mcp.css';
import styles from './directory.module.css';

export type DirectoryProps = {
  params: Promise<{ filter?: string[] }>;
  searchParams: Promise<{ utm_source?: string | string[] }>;
};

const inventory = cache(async (language: Language) => {
  const db = getDb();
  return db ? indexableRentals(db, undefined, language) : null;
});

async function search(params: DirectoryProps['params'], language: Language) {
  const { filter = [] } = await params;
  const path = [directory[language], ...filter].join('/');
  const district = districtPages.find(d => d.paths[language] === path);
  const zero = path === withoutFunds[language];
  if (!district && !zero && path !== directory[language]) notFound();
  const paths = district?.paths ?? (zero ? withoutFunds : directory);
  const homes = await inventory(language);
  const areas = populatedDistricts(homes ?? []);
  const rows = (homes ?? []).filter(h => (!district || h.postcode === district.postcode) && (!zero || h.funds === 0));
  const title = language === 'de'
    ? zero ? 'Genossenschaftswohnung ohne Eigenmittel in Wien'
      : district ? `Genossenschaftswohnungen in ${district.postcode} Wien · ${district.name}`
        : 'Genossenschaftswohnungen in Wien nach Bezirk'
    : zero ? 'Vienna co-op flats with no upfront contribution'
      : district ? `Co-op flats in ${district.name}, ${district.postcode} Vienna`
        : 'Co-op flats in Vienna by district';
  return { path, paths, district, zero, rows, areas, title, homes };
}

export async function directoryMetadata({ params }: DirectoryProps, language: Language) {
  const { path, paths, district, zero, rows, areas, title } = await search(params, language);
  const de = language === 'de';
  const place = district ? de ? `${district.postcode} Wien, ${district.name}` : `${district.name}, ${district.postcode} Vienna` : de ? 'Wien' : 'Vienna';
  const lowest = Math.min(...rows.flatMap(r => r.funds ?? []));
  const rents = rows.length > 1 && [rows[0], rows[rows.length - 1]].map(r => euros(r.rent, language));
  const description = !zero && rents ? de
    ? `${rows.length} Angebote für Genossenschaftswohnungen in ${place}. Miete ${rents.join(' bis ')} im Monat${Number.isFinite(lowest) ? `, Eigenmittel ab ${euros(lowest)}` : ''}. Bauträger und private Weitergaben im Vergleich.`
    : `${rows.length} co-op flat listings in ${place}. Rent ${rents.join(' to ')} a month${Number.isFinite(lowest) ? `, upfront contribution from ${euros(lowest, 'en')}` : ''}. Compare providers and private transfers.`
    : de ? zero ? 'Welche Wiener Inserate nennen ausdrücklich 0 € Finanzierungsbeitrag? Prüfe die Treffer und vergleiche Alternativen mit niedrigen Eigenmitteln.'
      : `Vergleiche Genossenschaftswohnungen in ${district?.name ?? 'Wien'} nach Miete, Eigenmitteln und Zimmerzahl. Prüfe Kosten und öffne das Originalinserat.`
    : zero ? 'Find co-op flats in Vienna that explicitly list a €0 Finanzierungsbeitrag. Check other move-in costs and compare low-contribution alternatives.'
      : `Compare monthly rent, upfront contributions and room counts for co-op flats in ${district?.name ?? 'Vienna'}. See provider listings and private transfers together.`;
  const meta = pageInfo(path, title, description);
  const images = [`/immo-wien-${language}.png`];
  const sparse = district && !areas.some(d => d.postcode === district.postcode);
  return {
    ...meta,
    ...(sparse ? { robots: { index: false, follow: true } }
      : { alternates: { canonical: path, languages: { en: paths.en, 'de-AT': paths.de, 'x-default': paths.en } } }),
    openGraph: { ...meta.openGraph, locale: de ? 'de_AT' : 'en_GB', images },
    twitter: { card: 'summary_large_image' as const, images },
  };
}

function Summary({ rows, de, zero, unavailable }: {
  rows: Rental[]; de: boolean; zero: boolean; unavailable: boolean;
}) {
  if (unavailable) return de ? 'Die Angebote lassen sich gerade nicht laden. Bitte versuche es später erneut.'
    : 'We couldn’t load the listings. Please try again later.';
  if (zero) {
    if (de) return <>
      {rows.length ? (rows.length === 1 ? 'Ein Inserat nennt' : `${rows.length} Inserate nennen`) + ' ausdrücklich 0 € Finanzierungsbeitrag.'
        : 'Derzeit nennt kein Inserat ausdrücklich 0 € Finanzierungsbeitrag.'}
      {' '}Schätzungen, Spannen, frühere Beiträge und fehlende Angaben zählen hier nicht als Treffer.
    </>;
    return <>
      {rows.length ? (rows.length === 1 ? 'One listing states' : `${rows.length} listings state`) : 'No listing currently states'}
      {' '}a €0 upfront contribution (<span lang="de-AT">Finanzierungsbeitrag</span>). We exclude estimates, ranges, past payments and missing amounts.
    </>;
  }
  const cheapest = rows[0];
  if (!cheapest) return de ? 'Derzeit gibt es hier keine passenden Inserate. Schau auch in den anderen Bezirken nach.'
    : 'No matching listings here at the moment. Try another district.';
  if (de) return <>
    {rows.length === 1 ? '1 Angebot' : `${rows.length} Angebote`} ab <strong>{euros(cheapest.rent)} Miete im Monat</strong>.
    {' '}{cheapest.estimatedFunds && cheapest.funds === null
      ? <>Die geschätzten Eigenmittel dafür betragen <strong>{cheapest.estimatedFunds}</strong>.</>
      : cheapest.originalFunds && cheapest.funds === null
      ? <><strong>{cheapest.originalFunds}</strong> waren als Eigenmittel angegeben. Der aktuelle Beitrag ist unbekannt.</>
      : cheapest.comparableFunds
      ? <>Geschätzte Eigenmittel <strong>{cheapest.comparableFunds.amount}</strong> ({cheapest.comparableFunds.basis}).</>
      : cheapest.funds === null ? 'Beim günstigsten Angebot fehlt die Angabe zum Finanzierungsbeitrag.'
      : <>Für diese Wohnung sind <strong>{euros(cheapest.funds)} Eigenmittel</strong> angegeben.</>}
  </>;
  return <>
    {rows.length === 1 ? '1 listing' : `${rows.length} listings`} from <strong>{euros(cheapest.rent, 'en')} a month</strong>.
    {' '}{cheapest.estimatedFunds && cheapest.funds === null
      ? <>Upfront contribution for this listing (<strong>{cheapest.estimatedFunds}</strong>).</>
      : cheapest.originalFunds && cheapest.funds === null
      ? <><strong>{cheapest.originalFunds}</strong>. The current contribution is unknown.</>
      : cheapest.comparableFunds
      ? <>Upfront contribution <strong>{cheapest.comparableFunds.amount}</strong>. {cheapest.comparableFunds.basis}.</>
      : cheapest.funds === null ? 'The lowest-rent listing omits the upfront contribution.'
      : <>That listing shows an upfront contribution of <strong>{euros(cheapest.funds, 'en')}</strong>.</>}
  </>;
}

export async function Directory({ params, searchParams, language }: DirectoryProps & { language: Language }) {
  const db = getDb();
  const [{ path, paths, district, zero, rows, areas, title, homes }, { utm_source }, member] = await Promise.all([
    search(params, language), searchParams, db && cookies().then(jar => membership(db, jar)).catch(() => null),
  ]);
  const de = language === 'de';
  const locale = de ? 'de-AT' : 'en';
  const home = de ? '/de' : '/';
  const hub = directory[language];
  const alternatives = zero ? (homes ?? []).filter(h => h.funds !== null && h.funds > 0)
    .sort((a, b) => a.funds! - b.funds!).slice(0, 5) : [];
  const crumbs = [
    { name: de ? 'Wien' : 'Vienna', path: home },
    { name: de ? 'Alle Bezirke' : 'All districts', path: hub },
    ...(path === hub ? [] : [{ name: district?.name ?? (de ? 'Ohne Eigenmittel' : 'No contribution'), path }]),
  ];
  const schema = {
    '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: site + path, inLanguage: locale,
    breadcrumb: {
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: site + c.path })),
    },
    ...(rows.length > 0 && { mainEntity: {
      '@type': 'ItemList', numberOfItems: rows.length,
      itemListElement: rows.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: site + rentalPath(r) })),
    } }),
  };
  const known = rows.filter(r => r.funds !== null).length;
  return <main className={`wrap ${styles.page}`} lang={locale} id="top" tabIndex={-1}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, '\\u003c') }} />
    <div className={styles.top}>
      <nav aria-label={de ? 'Brotkrumennavigation' : 'Breadcrumbs'}>
        {crumbs.map(c => c.path === path ? <span key={c.path} aria-current="page">{c.name}</span>
          : <a key={c.path} href={c.path}>{c.name}</a>)}
      </nav>
      <a href={campaignLink(de ? paths.en : paths.de, utm_source)} lang={de ? 'en' : 'de-AT'}
        hrefLang={de ? 'en' : 'de-AT'}>{de ? 'English' : 'Deutsch'}</a>
      <ShareSearch pathname={path} directoryLanguage={language} />
    </div>
    <h1>{title}</h1>
    <p className={styles.lead}><Summary rows={rows} de={de} zero={zero} unavailable={!homes} /></p>
    <div className={styles.jumps}>
      {(rows.length > 0 || alternatives.length > 0) && <a href="#angebote">
        {rows.length ? (de ? 'Zu den Angeboten' : 'See listings') : (de ? 'Zu den Alternativen' : 'See alternatives')} ↓
      </a>}
      <a href="#alarm">{de ? 'Wohnungsalarm' : 'Get alerts'} ↓</a>
    </div>
    <nav className={styles.areas} aria-label={de ? 'Suche eingrenzen' : 'Narrow your search'}>
      <a href={hub} aria-current={path === hub ? 'page' : undefined}>{de ? 'Ganz Wien' : 'All Vienna'}</a>
      {areas.map(d => <a key={d.postcode} href={d.paths[language]} aria-current={d.postcode === district?.postcode ? 'page' : undefined}>
        {d.postcode} {d.name} <span>({d.count})</span>
      </a>)}
      <a href={withoutFunds[language]} aria-current={zero ? 'page' : undefined}>{de ? 'Ohne Eigenmittel' : 'No upfront contribution'}</a>
    </nav>
    {rows.length > 0 && <>
      <h2 id="angebote">{zero ? (de ? 'Angebote mit 0 € Finanzierungsbeitrag' : 'Listings with a €0 contribution')
        : (de ? 'Was passt in dein Budget?' : 'What fits your budget?')}</h2>
      {!zero && <p>{de ? <>Eigenmittel bei {known} von {rows.length} {rows.length === 1 ? 'Angebot' : 'Angeboten'} bekannt.
        {' '}Mit einem Limit siehst du nur Angebote mit einem genauen aktuellen Betrag.</>
        : <>{known} of {rows.length} {rows.length === 1 ? 'listing gives' : 'listings give'} the upfront contribution
          {' '}(<span lang="de-AT">Finanzierungsbeitrag</span>). Setting a limit shows only listings with an exact current amount.</>}</p>}
      <RentalResults homes={rows} fixed={zero} language={language} district={!!district} />
    </>}
    {alternatives.length > 0 && <section>
      <h2 id={rows.length ? undefined : 'angebote'}>{de ? 'Alternativen mit niedrigen Eigenmitteln' : 'Alternatives with a low contribution'}</h2>
      <p>{de ? 'Für diese Wohnungen ist ein Finanzierungsbeitrag fällig. Der niedrigste angegebene Betrag steht oben.'
        : 'These flats require an upfront contribution. The lowest stated amount comes first.'}</p>
      <RentalResults homes={alternatives} fixed language={language} />
    </section>}
    {de && !zero && rows.length > 0 && <section className={styles.guide}>
      <h2>Gefördert oder freifinanziert in {district ? district.postcode + ' Wien' : 'Wien'}?</h2>
      <p>Die Höhe der Eigenmittel verrät dir nicht, ob eine Wohnung gefördert ist.
        Prüfe im Originalinserat die Vergabe. Wenn die Angabe fehlt, frag den Bauträger direkt.</p>
      <p>„Ist diese Wohnung freifinanziert oder gefördert? Brauche ich ein Wiener Wohn-Ticket?
        Wie hoch sind der aktuelle Finanzierungsbeitrag und die Kaution? Gibt es eine Ablöse?“</p>
      <a href="https://wohnberatung-wien.at/wohnungssuche/wohnungssuche">Vergabe und Voraussetzungen bei der Wohnberatung Wien ↗</a>
    </section>}
    {de ? zero && <section className={styles.guide}>
      <h2>Welche Kosten bleiben bei 0 € Eigenmitteln?</h2>
      <p>Der Finanzierungsbeitrag ist eine einmalige Zahlung für Grund- oder Baukosten. Die Miete zahlst du monatlich.
        Kläre vor einer Zusage, ob zusätzlich eine Kaution, ein Mitgliedsbeitrag oder eine Ablöse für Möbel anfällt.</p>
      <a href="https://wien.arbeiterkammer.at/beratung/wohnen/miete/wohnformen/Genossenschaftswohnungen.html">
        Mehr zum Finanzierungsbeitrag bei der AK Wien ↗
      </a>
    </section> : <section className={styles.guide}>
      <h2>{zero ? 'What might I still pay at move-in?' : 'What does Finanzierungsbeitrag mean?'}</h2>
      <p>For a Vienna co-op flat (<span lang="de-AT">Genossenschaftswohnung</span>), the
        {' '}<span lang="de-AT">Finanzierungsbeitrag</span> is a one-time contribution towards land or construction costs.
        Even at €0, ask about a deposit (<span lang="de-AT">Kaution</span>),
        a membership fee or a payment for furniture (<span lang="de-AT">Ablöse</span>).</p>
      <p>Moving to Vienna? Ask the provider which eligibility rules and documents apply to this flat before you apply.</p>
      <a href="https://www.wien.gv.at/en/housing/flat-types">City of Vienna guide to rental housing and eligibility ↗</a>
    </section>}
    <aside className={styles.alert} id="alarm">
      <div>
        <h2>{de ? 'Kostenloser Wohnungsalarm per E-Mail' : 'Free email alert for new flats'}</h2>
        <p>{de ? `Neue Bauträgerangebote ${district ? 'in ' + district.postcode + ' Wien' : 'in ganz Wien'}. Mit Pro kommen Treffer auch per Telegram und du kannst mehrere Suchaufträge anlegen.`
          : `New provider offers in ${district ? district.postcode + ' Vienna' : 'all Vienna'}. Pro adds Telegram and more than one search.`}</p>
        {!member && <AlertLink href={campaignLink(home, utm_source) + '#access'} language={language} />}
      </div>
      {member ? <a href="/alerts">{de ? 'Meine Suchaufträge' : 'My alerts'} ↗</a>
        : <FreeAlert limits german={de} filters={{ district: district?.postcode, ...(zero && { max_contribution: 0, strict_budget: true }) }} />}
    </aside>
    <nav className={styles.more} aria-label={de ? 'Weitere Suchmöglichkeiten' : 'More searches'}>
      <a href={'/coop' + (district ? '?bezirk=' + district.postcode : '')}>{de ? 'Bauträgerangebote (EN)' : 'Housing providers'} ↗</a>
      <a href={'/coop/private' + (district ? '?bezirk=' + district.postcode : '')}>{de ? 'Private Weitergaben (EN)' : 'Private transfers'} ↗</a>
      <a href={home}>{de ? 'Zur Wohnungssuche in Wien' : 'Search all Vienna apartments'} ↗</a>
    </nav>
  </main>;
}
