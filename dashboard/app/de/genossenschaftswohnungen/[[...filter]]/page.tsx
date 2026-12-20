import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { ShareSearch } from '@/components/ShareSearch';
import { directory, districtPages, euros, populatedDistricts, rentalPath, withoutFunds } from '@/lib/coop-directory';
import { indexableRentals } from '@/lib/indexable-listings';
import { getDb } from '@/lib/mongodb';
import { membership } from '@/lib/mcp/alert-access';
import { pageInfo, site } from '@/lib/site';
import { campaignLink } from '@/lib/campaign';
import { AlertLink, RentalResults } from '../RentalResults';
import styles from '../directory.module.css';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ filter?: string[] }>;
  searchParams: Promise<{ utm_source?: string | string[] }>;
};

const inventory = cache(async () => {
  const db = getDb();
  return db ? indexableRentals(db) : null;
});

async function search(params: Props['params']) {
  const { filter = [] } = await params;
  const path = [directory, ...filter].join('/');
  const district = districtPages.find(d => d.path === path);
  const zero = path === withoutFunds;
  if (!district && !zero && path !== directory) notFound();
  const homes = await inventory();
  const areas = populatedDistricts(homes ?? []);
  const rows = (homes ?? []).filter(h => (!district || h.postcode === district.postcode) && (!zero || h.funds === 0));
  const title = zero ? 'Genossenschaftswohnung ohne Eigenmittel in Wien'
    : district ? `Genossenschaftswohnungen in ${district.postcode} Wien · ${district.name}`
      : 'Genossenschaftswohnungen in Wien nach Bezirk';
  return { path, district, zero, rows, areas, title, homes };
}

export async function generateMetadata({ params }: Props) {
  const { path, district, zero, areas, title } = await search(params);
  const location = district ? district.name : 'Wien';
  const description = zero
    ? 'Welche Wiener Inserate nennen ausdrücklich 0 € Finanzierungsbeitrag? Prüfe die Treffer und vergleiche Alternativen mit niedrigen Eigenmitteln.'
    : `Vergleiche Genossenschaftswohnungen in ${location} nach Miete, Eigenmitteln und Zimmerzahl. Prüfe Kosten und öffne das Originalinserat.`;
  const meta = pageInfo(path, title, description);
  return {
    ...meta,
    ...(district && !areas.some(d => d.path === path) && { robots: { index: false, follow: true } }),
    openGraph: { ...meta.openGraph, locale: 'de_AT', images: ['/immo-wien-de.png'] },
    twitter: { card: 'summary_large_image' as const, images: ['/immo-wien-de.png'] },
  };
}

export default async function GermanRentals({ params, searchParams }: Props) {
  const db = getDb();
  const [{ path, district, zero, rows, areas, title, homes }, { utm_source }, member] = await Promise.all([
    search(params), searchParams, db && cookies().then(jar => membership(db, jar)).catch(() => null),
  ]);
  const alternatives = zero ? (homes ?? []).filter(h => h.funds !== null && h.funds > 0)
    .sort((a, b) => a.funds! - b.funds!).slice(0, 5) : [];
  const crumbs = [
    { name: 'Wien', path: '/de' },
    { name: 'Alle Bezirke', path: directory },
    ...(path === directory ? [] : [{ name: district?.name ?? 'Ohne Eigenmittel', path }]),
  ];
  const schema = {
    '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: site + path, inLanguage: 'de-AT',
    breadcrumb: {
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: site + c.path })),
    },
    ...(rows.length > 0 && { mainEntity: {
      '@type': 'ItemList', numberOfItems: rows.length,
      itemListElement: rows.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: site + rentalPath(r) })),
    } }),
  };
  const cheapest = rows[0];
  const known = rows.filter(r => r.funds !== null).length;
  return <main className={`wrap ${styles.page}`} lang="de-AT" id="top" tabIndex={-1}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, '\\u003c') }} />
    <div className={styles.top}>
      <nav aria-label="Brotkrumennavigation">
        {crumbs.map(c => c.path === path ? <span key={c.path} aria-current="page">{c.name}</span>
          : <a key={c.path} href={c.path}>{c.name}</a>)}
      </nav>
      <ShareSearch pathname={path} german />
    </div>
    <h1>{title}</h1>
    <p className={styles.lead}>
      {!homes ? 'Die Angebote lassen sich gerade nicht laden. Bitte versuche es später erneut.'
        : zero ? <>
          {rows.length ? (rows.length === 1 ? 'Ein Inserat nennt' : `${rows.length} Inserate nennen`) + ' ausdrücklich 0 € Finanzierungsbeitrag.'
            : 'Derzeit nennt kein Inserat ausdrücklich 0 € Finanzierungsbeitrag.'}
          {' '}Fehlt die Angabe, zählt die Wohnung hier nicht als Treffer.
        </> : cheapest ? <>
          {rows.length === 1 ? '1 Angebot' : `${rows.length} Angebote`} ab <strong>{euros(cheapest.rent)} Miete im Monat</strong>.
          {' '}{cheapest.estimatedFunds ? <>Die geschätzten Eigenmittel dafür betragen <strong>{cheapest.estimatedFunds}</strong>.</>
            : cheapest.funds === null ? 'Beim günstigsten Angebot fehlt die Angabe zum Finanzierungsbeitrag.'
            : <>Für diese Wohnung sind <strong>{euros(cheapest.funds)} Eigenmittel</strong> angegeben.</>}
        </> : 'Derzeit gibt es hier keine passenden Inserate. Schau auch in den anderen Bezirken nach.'}
    </p>
    <div className={styles.jumps}>
      {(rows.length > 0 || alternatives.length > 0) && <a href="#angebote">
        {rows.length ? 'Zu den Angeboten' : 'Zu den Alternativen'} ↓
      </a>}
      <a href="#alarm">Wohnungsalarm ↓</a>
    </div>
    <nav className={styles.areas} aria-label="Suche eingrenzen">
      <a href={directory} aria-current={path === directory ? 'page' : undefined}>Ganz Wien</a>
      {areas.map(d => <a key={d.path} href={d.path} aria-current={d.path === path ? 'page' : undefined}>
        {d.postcode} {d.name} <span>({d.count})</span>
      </a>)}
      <a href={withoutFunds} aria-current={zero ? 'page' : undefined}>Ohne Eigenmittel</a>
    </nav>
    {rows.length > 0 && <>
      <h2 id="angebote">{zero ? 'Angebote mit 0 € Finanzierungsbeitrag' : 'Was passt in dein Budget?'}</h2>
      {!zero && <p>Eigenmittel bei {known} von {rows.length} {rows.length === 1 ? 'Angebot' : 'Angeboten'} bekannt.
        {' '}Ein Limit für Eigenmittel blendet Angebote mit Schätzungen, Spannen oder ohne Angabe aus.</p>}
      <RentalResults homes={rows} fixed={zero} />
    </>}
    {alternatives.length > 0 && <section>
      <h2 id={rows.length ? undefined : 'angebote'}>Alternativen mit niedrigen Eigenmitteln</h2>
      <p>Für diese Wohnungen ist ein Finanzierungsbeitrag fällig. Der niedrigste angegebene Betrag steht oben.</p>
      <RentalResults homes={alternatives} fixed />
    </section>}
    {zero && <section className={styles.guide}>
      <h2>Welche Kosten bleiben bei 0 € Eigenmitteln?</h2>
      <p>Der Finanzierungsbeitrag ist eine einmalige Zahlung für Grund- oder Baukosten. Die Miete zahlst du monatlich.
        Kläre vor einer Zusage, ob zusätzlich eine Kaution, ein Mitgliedsbeitrag oder eine Ablöse für Möbel anfällt.</p>
      <a href="https://wien.arbeiterkammer.at/beratung/wohnen/miete/wohnformen/Genossenschaftswohnungen.html">
        Mehr zum Finanzierungsbeitrag bei der AK Wien ↗
      </a>
    </section>}
    <aside className={styles.alert} id="alarm">
      <div>
        <h2>Neue Wohnungen per E-Mail oder Telegram</h2>
        <p>Mit Immo-Wien Pro kannst du Bezirk, Monatsmiete und Eigenmittel für deinen Suchauftrag festlegen.</p>
      </div>
      {member ? <a href="/alerts">Meine Suchaufträge ↗</a>
        : <AlertLink href={campaignLink('/de', utm_source) + '#access'} />}
    </aside>
    <nav className={styles.more} aria-label="Weitere Suchmöglichkeiten">
      <a href={'/coop' + (district ? '?bezirk=' + district.postcode : '')}>Bauträgerangebote (EN) ↗</a>
      <a href={'/coop/private' + (district ? '?bezirk=' + district.postcode : '')}>Private Weitergaben (EN) ↗</a>
      <a href="/de">Zur Wohnungssuche in Wien ↗</a>
    </nav>
  </main>;
}
