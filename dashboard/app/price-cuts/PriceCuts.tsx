import Form from 'next/form';
import Link from 'next/link';
import { districts } from '@/lib/district-names';
import { validateDistrict } from '@/lib/validators';
import { median } from '@/lib/market-history';
import { ListingMark } from '@/components/AccountStatus';
import { ShareSearch } from '@/components/ShareSearch';
import { campaignLink, campaignSource } from '@/lib/campaign';
import { directory, type Language } from '@/lib/coop-directory';
import { getDb } from '@/lib/mongodb';
import { priceCuts } from '@/lib/price-cut-paths';
import { cutDays, loadPriceCuts, type PriceCut } from '@/lib/price-cuts';
import { pageInfo, site } from '@/lib/site';
import styles from '../_rentals/directory.module.css';

export type PriceCutsProps = { searchParams: Promise<{ district?: string; utm_source?: string | string[] }> };

const titles = { de: 'Preissenkungen bei Eigentumswohnungen in Wien', en: 'Price cuts on Vienna apartments for sale' };

export function priceCutsMetadata(language: Language) {
  const de = language === 'de';
  const meta = pageInfo(priceCuts[language], titles[language], de
    ? `Welche Wiener Eigentumswohnungen wurden in den letzten ${cutDays} Tagen günstiger? Vergleiche den alten und den neuen Angebotspreis.`
    : `See which Vienna apartments for sale lowered their asking price in the past ${cutDays} days, with the old and new price side by side.`);
  return {
    ...meta,
    alternates: { ...meta.alternates, languages: { en: priceCuts.en, 'de-AT': priceCuts.de, 'x-default': priceCuts.en } },
    openGraph: { ...meta.openGraph, locale: de ? 'de_AT' : 'en_GB' },
  };
}

const listing = (cut: PriceCut) => '/dashboard/listings/' + cut.id;

export async function PriceCuts({ searchParams, language }: PriceCutsProps & { language: Language }) {
  const { utm_source, district } = await searchParams;
  const code = typeof district === 'string' ? validateDistrict(district) : null;
  const db = getDb();
  const report = db && await loadPriceCuts(db).catch(error => {
    console.error('[price-cuts]', error instanceof Error ? error.message : error);
    return null;
  });
  const cuts = (report?.cuts ?? []).filter(cut => !code || cut.postcode === code);
  const typical = median(cuts.map(cut => cut.pct));
  const de = language === 'de';
  const locale = de ? 'de-AT' : 'en-GB';
  const title = titles[language];
  const path = priceCuts[language];
  const home = de ? '/de' : '/';
  const source = campaignSource(utm_source);
  const search = new URLSearchParams({ ...(code && { district: code }), ...(source && { utm_source: source }) }).toString();
  const other = (de ? priceCuts.en : priceCuts.de) + (search && '?' + search);
  const place = code ? ` in ${code} ${districts[(Number(code) - 1010) / 10]}` : '';
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const day = (at: number, month: 'long' | 'short') => <time dateTime={new Date(at).toISOString()}>
    {new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Vienna', day: 'numeric', month, year: 'numeric' }).format(at)}
  </time>;
  const schema = {
    '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: site + path, inLanguage: de ? 'de-AT' : 'en',
    ...(cuts.length > 0 && { mainEntity: { '@type': 'ItemList', numberOfItems: cuts.length,
      itemListElement: cuts.map((cut, i) => ({ '@type': 'ListItem', position: i + 1, url: site + listing(cut) })) } }),
  };

  return <main className={`wrap ${styles.page}`} lang={de ? 'de-AT' : 'en'} id="top" tabIndex={-1}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, '\\u003c') }} />
    <div className={styles.top}>
      <nav aria-label={de ? 'Brotkrumennavigation' : 'Breadcrumbs'}>
        <a href={home}>{de ? 'Wien' : 'Vienna'}</a>
        <span aria-current="page">{de ? 'Preissenkungen' : 'Price cuts'}</span>
      </nav>
      <a href={other} lang={de ? 'en' : 'de-AT'}
        hrefLang={de ? 'en' : 'de-AT'}>{de ? 'English' : 'Deutsch'}</a>
      <ShareSearch pathname={path + (code ? '?district=' + code : '')} directoryLanguage={language} />
    </div>
    <h1>{title}</h1>
    <Form action={path} className="my-4 flex flex-wrap items-center gap-3">
      {source && <input type="hidden" name="utm_source" value={source} />}
      <label>{de ? 'Bezirk' : 'District'} <select key={code} className="rounded border p-2" name="district" autoComplete="off" defaultValue={code ?? ''}>
        <option value="">{de ? 'Ganz Wien' : 'All Vienna'}</option>
        {districts.map((name, i) => <option key={name} value={1010 + i * 10}>{i + 1}. {name}</option>)}
      </select></label>
      <button className="underline">{de ? 'Anzeigen' : 'Apply'}</button>
      {code && <Link className="underline" href={campaignLink(path, utm_source)}>{de ? 'Bezirk zurücksetzen' : 'Clear district'}</Link>}
    </Form>
    <p className={styles.lead} aria-live="polite">
      {!report ? (de ? 'Die Preise lassen sich gerade nicht laden. Bitte versuche es später erneut.'
        : 'We couldn’t load the prices. Please try again later.')
      : !cuts.length ? (de ? `In den letzten ${cutDays} Tagen haben wir${place} keine passende Preissenkung erfasst.`
        : `We recorded no matching price cuts${place} in the past ${cutDays} days.`)
      : de ? <>Bei <strong data-testid="cut-count">{cuts.length}</strong> {cuts.length === 1 ? 'Wohnung' : 'Wohnungen'}{place} haben wir in den
        letzten {cutDays} Tagen einen niedrigeren Angebotspreis erfasst. Der mittlere Nachlass (Median) beträgt{' '}
        <strong>{number.format(typical!)} %</strong>. Stand {day(report.loadedAt, 'long')}.</>
      : <>We recorded a lower asking price on <strong data-testid="cut-count">{cuts.length}</strong>{' '}
        {cuts.length === 1 ? 'home' : 'homes'}{place} in the past {cutDays} days. The median cut was{' '}
        <strong>{number.format(typical!)}%</strong>. As of {day(report.loadedAt, 'long')}.</>}
    </p>
    {cuts.length > 0 && <>
      <div className={styles.count}>
        <h2>{de ? 'Größte Senkung zuerst' : 'Largest cut first'}</h2>
        {de && <span>Details auf Englisch</span>}
      </div>
      <ul className={styles.results}>
        {cuts.map(cut => <li key={cut.id}>
          <a href={listing(cut)}>
            <div className={styles.facts}>
              <strong>{cut.district} <span>· {cut.postcode} {de ? 'Wien' : 'Vienna'}</span> <ListingMark id={cut.id} de={de} /></strong>
              <span>{number.format(cut.rooms)} {de ? 'Zimmer' : cut.rooms === 1 ? 'room' : 'rooms'} · {number.format(cut.area)} m²
                {cut.source && ' · ' + cut.source} · {de ? 'erfasst am' : 'seen'} {day(cut.at, 'short')}</span>
            </div>
            <div><span>{de ? 'Vorher' : 'Before'}</span><strong>{euro.format(cut.before)}</strong></div>
            <div><span>{de ? 'Jetzt' : 'Now'} · −{number.format(cut.pct)}{de ? ' ' : ''}%</span><strong>{euro.format(cut.price)}</strong></div>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 12h16m-7-7 7 7-7 7" />
            </svg>
          </a>
        </li>)}
      </ul>
    </>}
    <section className={styles.guide}>
      <h2>{de ? 'Wie wir zählen' : 'How we count'}</h2>
      <p>{de
        ? 'Wir vergleichen den aktuellen Angebotspreis mit dem vorherigen Preis im selben Inserat. Das Datum zeigt, wann wir den neuen Preis gesehen haben. Du siehst Senkungen von 2 bis 30 %. Stand im selben Inserat früher schon ein niedrigerer Preis als der vorherige, lassen wir es weg. Unbefristet vermietete Wohnungen und Wohnungen auf Baurechtsgrund lassen wir ebenfalls weg, wenn das Inserat darauf hinweist. Erkennen wir dieselbe Wohnung auf mehreren Portalen, zählt sie einmal. War sie schon vor diesen 14 Tagen oder vor Erscheinen des Inserats auf einem anderen Portal ähnlich günstig, zählt sie nicht.'
        : 'We compare the current asking price with the previous one in the same ad. The date is when we saw the new price. The list covers cuts of 2 to 30%. If the same ad once asked less than its previous price, we leave it out. We also leave out homes with an open-ended tenancy or leased land if the ad says so. When we recognise a home on several sites, it counts once. We leave it out if another site already offered a similar or lower price before these 14 days or before this ad appeared.'}</p>
      <p>{de
        ? 'Auch ein gesenkter Preis kann noch hoch sein. Öffne die Wohnung und vergleiche den Preis pro m² mit dem Bezirk. Den tatsächlichen Verkaufspreis kennen wir nicht.'
        : 'A lower price can still be a high one. Open the home and compare its price per m² with the district. We don’t know the final sale price.'}</p>
    </section>
    <aside className={styles.alert}>
      <div>
        <h2>{de ? 'Alle Eigentumswohnungen durchsuchen' : 'Search every home for sale'}</h2>
        <p>{de ? 'Filtere nach Bezirk, Preis und Größe. Die Suche ist kostenlos und braucht kein Konto.'
          : 'Filter by district, price and size. The search is free and needs no account.'}</p>
      </div>
      <a href="/dashboard">{de ? 'Zur Suche (Englisch)' : 'Start searching'} ↗</a>
    </aside>
    <nav className={styles.more} aria-label={de ? 'Weitere Suchmöglichkeiten' : 'More searches'}>
      <a href={campaignLink('/mcp', utm_source) + '#connect'}>{de ? 'Preissenkungen mit KI abfragen (EN)' : 'Ask your assistant for price cuts'} ↗</a>
      <a href="/buyer-check">{de ? 'Kaufkosten berechnen (EN)' : 'Estimate your buying costs'} ↗</a>
      <a href={directory[language]}>{de ? 'Genossenschaftswohnungen in Wien' : 'Co-op flats in Vienna'} ↗</a>
    </nav>
  </main>;
}
