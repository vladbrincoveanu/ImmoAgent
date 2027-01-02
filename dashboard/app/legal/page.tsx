import { brand, freeListings, freeMcpQueries, monthlyEuro } from '@/lib/site';
import contact from '@/lib/contact.json';
import { onVps } from '@/lib/hosting';
import { operator } from '@/lib/operator';
import { AnalyticsChoice } from '@/components/AnalyticsChoice';
import { posthogEnabled } from '@/lib/posthog';
import { Disclosure } from './Disclosure';
import styles from './legal.module.css';

export const metadata = {
  title: 'Privacy, terms & legal notice',
  robots: { index: false, follow: true, nosnippet: true },
};

async function showEmail() {
  'use server';
  return <a href={'mailto:' + contact.email}>{contact.email}</a>;
}

async function showOperator() {
  'use server';
  const business = operator();
  if (!business) return null;
  return <address>
    <strong>{business.name}</strong><br />{business.address}
    {business.details && <><br />{business.details}</>}
  </address>;
}

export default async function Legal({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const de = (await searchParams).lang === 'de';
  return <main className={'wrap ' + styles.page} id="top" tabIndex={-1} lang={de ? 'de-AT' : 'en'}>
    <a className={styles.lang} href={de ? '/legal' : '/legal?lang=de'} hrefLang={de ? 'en' : 'de-AT'}>{de ? 'English' : 'Deutsch'}</a>
    <h1>{de ? 'Rechtliches' : 'Privacy & terms'}<span>.</span></h1>
    <nav aria-label={de ? 'Abschnitte' : 'On this page'}>
      <a href="#privacy">{de ? 'Datenschutz & Cookies' : 'Privacy & cookies'}</a>
      <a href="#terms">{de ? 'Nutzungsbedingungen' : 'Terms of use'}</a>
      <a href="#imprint">{de ? 'Impressum' : 'Legal notice'}</a>
    </nav>
    <section id="privacy">
      <h2>{de ? 'Datenschutz & Cookies' : 'Privacy & cookies'}</h2>
      <p>{de ? 'Verantwortlich ist der im ' : 'The operator in the '}<a href="#imprint">{de ? 'Impressum' : 'legal notice'}</a>
        {de ? ' genannte Anbieter. ' : ' is the data controller. '}
        <a href="#contact">{de ? 'Kontakt für Datenschutzanfragen' : 'Contact us about your privacy rights'}</a>.</p>
      <p>{de ? 'Für den täglichen Kaufalarm speichern wir deine E-Mail-Adresse und bereits gemeldete Treffer bis zur Abmeldung. Für Widerrufe speichern wir Kontaktdaten, Vertragsangabe und Eingangszeit zur Bearbeitung und zum Nachweis.'
        : 'For daily sale alerts we store your email and identifiers of matches already sent until you unsubscribe. We retain contact details, the contract reference and receipt time to process and document withdrawals.'}</p>
      {de ? <GermanPrivacy /> : <Privacy />}
      {posthogEnabled() && <>
        <h3 id="analytics">{de ? 'Optionale Analyse mit PostHog EU' : 'Optional analytics with PostHog EU'}</h3>
        {de ? <p>Nur mit deiner Einwilligung senden wir PostHog EU öffentliche Seitenkategorien, Herkunft, ausgewählte Kampagnenkennungen, Klicks auf Anbieter, Wartelisteneinträge und den Start einer Zahlung. Ein Zufallscode verbindet diese Ereignisse für einen Besuch. Keine Eingaben, E-Mail-Adressen, Inseratsnummern oder Aufzeichnungen. PostHog speichert Ereignisse im kostenlosen Tarif ein Jahr. Ein Cookie merkt sich deine Entscheidung 180 Tage. Du kannst sie hier jederzeit ändern.</p>
          : <p>With your permission we send PostHog EU public page categories, referral channels, selected campaign tags, provider clicks, waitlist joins and checkout starts. A random code groups events for one visit. We exclude form contents, email addresses, listing IDs and session recordings. PostHog retains events for one year on the free plan. A cookie remembers your choice for 180 days. You can change it here at any time.</p>}
        <AnalyticsChoice de={de} />
      </>}
      <h3>{de ? 'Deine Rechte' : 'Your choices and rights'}</h3>
      <p>{de ? <>Unter <a href="/account">Konto</a> kannst du deinen Namen ändern, deine Daten herunterladen, den Verlauf deaktivieren oder dein Suchprofil löschen. Für Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit oder Widerspruch gegen eine Verarbeitung auf Grundlage berechtigter Interessen schreib uns. Du kannst dich bei der <a href="https://dsb.gv.at/">österreichischen Datenschutzbehörde</a> beschweren.</>
        : <>In <a href="/account">your account</a> you can edit your name, download your data, switch off history or delete your search profile. Contact us for access, correction, erasure, restriction or portability, or to object to processing based on legitimate interests. You can complain to the <a href="https://dsb.gv.at/">Austrian Data Protection Authority</a>.</>}</p>
    </section>
    <section id="terms">
      <p><a href="/withdraw">{de ? '14 Tage Widerrufsrecht · Belehrung und Formular' : '14-day withdrawal right · Notice and form'}</a></p>
      <h2>{de ? 'Nutzungsbedingungen' : 'Terms of use'}</h2>
      {de ? <>
        <p>{brand} hilft beim Vergleich von Wohnungsangeboten in Wien. Wir vermitteln keine Immobilien. Angebote, Fotos und Beschreibungen stammen von Dritten. Rechte bleiben bei den jeweiligen Inhabern. Bitte melde Fehler oder Rechteverletzungen mit dem Link zum Inserat.</p>
        <p>Preise, Verfügbarkeit, Förderbedingungen, Adressen und Entfernungen können unvollständig, geschätzt oder veraltet sein. Prüfe sie direkt beim Anbieter. Ein entferntes Inserat belegt keinen Verkauf. Bewertungen, Finanzierungsbeispiele und Renditen dienen der Orientierung. Sie ersetzen weder eine Kreditentscheidung noch eine Finanz-, Rechts- oder Steuerberatung.</p>
        <p>Die Suche auf der Website, das Suchprofil und ein Alarm für Genossenschaftswohnungen pro E-Mail-Adresse sind kostenlos. Bei Kaufangeboten zeigt eine kostenlose Suche in Liste und Karte die {freeListings} besten Treffer. Alle Treffer erfordern Pro. Für MCP sind {freeMcpQueries} Datenabfragen pro IP-Adresse kostenlos. Weitere Abfragen erfordern Pro. Die Testphase startet kein Abo. Pro kostet €{monthlyEuro} pro Monat inkl. etwaiger USt. und verlängert sich monatlich bis zur Kündigung über <a href="/mcp/account">Keys &amp; billing</a>. Die Warteliste ist kostenlos. Das Löschen des Suchprofils beendet das Abo nicht. Benachrichtigungen können ausfallen oder verspätet eintreffen.</p>
        <p>Schütze deine Schlüssel, verwende nur eigene Kontaktwege und umgehe keine Zugriffsbeschränkungen. Gesetzliche Verbraucherrechte und zwingende Haftung bleiben unberührt.</p>
      </> : <>
        <p>{brand} helps you compare homes in Vienna. We do not broker transactions. Third parties supply listings, photos and descriptions and retain their rights. To report an error or request removal, email us the listing link.</p>
        <p>Prices, availability, eligibility, addresses and distances may be incomplete, approximate or out of date. Verify them with the advertiser. A removed listing does not prove a sale. Scores, financing examples and yield estimates are for comparison only. They are neither loan approvals nor financial, legal or tax advice.</p>
        <p>Website search, search profiles and one co-op alert per email address are free. For homes for sale, a free search shows the top {freeListings} results in the list and on the map. Seeing every result requires Pro. The MCP trial includes {freeMcpQueries} data queries per IP address. Further queries require Pro. The trial never starts a subscription. Pro costs €{monthlyEuro} per month including applicable VAT and renews monthly until cancelled in <a href="/mcp/account">Keys &amp; billing</a>. The waitlist is free. Deleting a profile leaves Pro billing and alerts active. Alerts may arrive late or fail to arrive.</p>
        <p>Protect your keys, use only contact details you control and respect access limits. These terms preserve statutory consumer rights and any liability that cannot be excluded by law.</p>
      </>}
    </section>
    <section id="imprint" data-nosnippet="">
      <h2>{de ? 'Impressum' : 'Legal notice'}</h2>
      <p id="contact"><strong>{brand}</strong></p>
      <Disclosure action={showEmail} de={de}
        label={de ? 'E-Mail-Adresse anzeigen' : 'Show email address'} />
      {await showOperator()}
      <p>{de ? 'Zweck der Website ist die Suche und der Vergleich von Immobilien in Wien.' : 'This website provides search and comparison tools for Vienna real estate.'}</p>
    </section>
  </main>;
}

function Privacy() {
  return <>
    <h3>Searches and sign-in</h3>
    <p>Browse without an account. When you save a search, we store its name and filters, which can include a budget or commute destination. As a guest you access these records with a random browser ID. You choose whether to move them into an account. Remove searches in Listings before clearing your cookies, or contact us for help. Expiring a cookie does not erase server records.</p>
    <p>If you choose Google sign-in, Google supplies your account identifier, verified email and profile name. We keep a hash of the identifier, your email, display name, registration and latest sign-in times, and session records to run the account. We keep searches until removed and profile data until account deletion. We use this information to provide the features you request (GDPR Art. 6(1)(b)). If you watch a home, we store its listing ID, the last price we saw and the date, and email you when the price drops or the ad is taken down. Stop at any time in your account.</p>
    <p>Favourites you save without signing in stay in your browser, with the steps and details you record for them. If you sign in and save or move favourites to your account, we store their listing IDs or ad addresses, the last price we saw, the dates, and those steps and details until you remove the favourite or delete your account (Art. 6(1)(b)). Details you copy from an exposé can include an exact address. Price emails are off until you turn them on. We then email you when the asking price of a favourite changes, and you can turn them off for one home or all of them. Private notes and photos you add stay in your browser. We never receive them.</p>
    <p>The weekly email is optional and off by default. With your consent (Art. 6(1)(a)), we use your saved searches, watched homes, area preferences and name to pick up to three homes for sale and email them to you on Thursdays. We never use your listing history for it. We store when you turned it on, the day of the last email and identifiers of homes already sent until you turn it off. You can withdraw consent in your account or with the link in every email.</p>
    <p>Listing history is optional and off by default. With your consent (Art. 6(1)(a)), we keep the IDs and times of the last 200 distinct listings you open or share here, including provider pages you open from our co-op lists. We use them to mark listings as viewed or shared in your results. If you switched history on before we offered marks, we keep only the last 20 you open and show no marks until you turn them on. Clear the list or withdraw consent in your account at any time. Switching it off erases the list and leaves past lawful processing unaffected. We do not read Chrome browsing history.</p>
    <h3>Cookies and site operation</h3>
    <p>We use first-party cookies for guest saves (one year from the last save), Google sign-in verification (10 minutes), account and Pro sessions (30 days each) and checkout claims (one day). Blocking cookies limits those features. We use no advertising cookies. Your browser also keeps the filters you last chose, including a budget, cash limit or commute destination, so they are there when you return. When you open a search page without filters in its link, your browser sends them to us to find matching homes, like filters you enter by hand. Reset the filters or clear your browser data to remove them.</p>
    {!onVps && <p>We use <a href="https://vercel.com/docs/analytics/privacy-policy">Vercel Web Analytics</a> to count visitors and page views on public pages without analytics cookies. Vercel discards the visitor identifier after 24 hours. We keep the campaign source and remove search filters from the page URL sent to analytics.</p>}
    <p>We also estimate how many visitors see the Pro price and click an offer button. To avoid counting repeats, our server combines the IP address and browser type with a random key that changes daily. We store a temporary code for this count without saving the address or browser details. The code and key expire shortly after the end of the Vienna day. Only totals remain.</p>
    <p>To see which public pages help people find housing, we use a separate code made the same way. We count the traffic source category, the link’s campaign tag or the social network it came from, first public page and language, clicks to providers, new waitlist signups, checkout starts and first payments. We exclude search terms, filters and listing IDs. A random code held in page memory links a click to the current visit. The visit ends after 30 minutes of inactivity or at Vienna midnight. A one-time code links a checkout to the visit totals for up to 24 hours. After expiry only totals remain. We use no extra cookies for this and skip these counts when your browser sends Do Not Track or Global Privacy Control.</p>
    <p>Administrators can connect Google Search Console to see which queries show our pages in Google results and how often people click. We display these aggregate reports on demand without storing the queries in our database or matching them to visitors or payments. Only the connecting administrator gets two extra cookies, one for verification (10 minutes) and one for encrypted read-only access (up to one hour).</p>
    <p>Hosting and database providers process requests and stored records. For security and to measure demand, we use technical logs, short-lived abuse counters and aggregate campaign counts (legitimate interests, Art. 6(1)(f)). Abuse counters expire after about two hours. We keep daily totals of blocked requests and of free MCP use by type of assistant, without IP addresses or search terms. Maps and images can send your IP address and requested area or image to OpenStreetMap, the City of Vienna and listing hosts.</p>
    <h3>Apartment buyer check</h3>
    <p>To enforce the one-time MCP trial, we use a secret key to turn your IP address into a code. We keep the code and query count for as long as the trial is offered. These records contain no IP addresses or search terms. People using the same address share the allowance.</p>
    <p>The website calculates your entries in this tab. If you watch an ad, this tab stores the listing ID, label and starting terms until you remove it or end the tab session. The buyer MCP processes tool inputs to return results without saving the evidence. Your assistant may retain messages. Use anonymous labels and keep original documents private. If you request contact about the review pilot, we store your email, eligibility confirmations, proposed price and request date separately from Pro. Contact us to withdraw your request.</p>
    <p>Ask Muse on a home’s page opens Muse, an AI assistant from Meta, with a message that contains the ad link, district, size, rooms and price. It leaves out your search and financing. Nothing goes to Muse until you select the link. From then on Meta’s privacy policy applies.</p>
    <h3>Pro and communications</h3>
    <p>To provide requested services (Art. 6(1)(b)), we process waitlist email, language, source and preferences, alert filters and destinations, delivery records, subscription references and API usage. Stripe handles payment. Email providers and Telegram deliver messages to your chosen destinations. Feedback includes your message and any reply address you supply.</p>
    <p>We need these details for the relevant request or subscription. Remove Pro alerts in <a href="/alerts">My alerts</a>. Every free alert email has a link that deletes the alert. We delete free alerts that stay unconfirmed for seven days when the next one is created. Contact us to leave the waitlist. We retain service records while needed for delivery, support and disputes, and billing records for legally required periods (Art. 6(1)(c)). Providers may process data outside the EEA. Contact us for information on destinations and applicable transfer safeguards.</p>
  </>;
}

function GermanPrivacy() {
  return <>
    <h3>Suche und Anmeldung</h3>
    <p>Du kannst ohne Konto suchen. Beim Speichern einer Suche speichern wir Namen und Filter, etwa Budget und Pendelziel. Als Gast greifst du über eine zufällige Browserkennung darauf zu. Du entscheidest, ob du die Suchen ins Konto verschiebst. Lösche Suchen vor dem Löschen der Cookies unter „Listings“ oder kontaktiere uns. Der Ablauf des Cookies löscht keine Serverdaten.</p>
    <p>Bei der Google-Anmeldung erhalten wir Kennung, bestätigte E-Mail-Adresse und Profilnamen. Für das Konto speichern wir einen Hash der Kennung, E-Mail, Anzeigenamen, Registrierungszeitpunkt, letzte Anmeldung und Sitzungsdaten. Suchen bleiben bis zur Entfernung, Profildaten bis zur Kontolöschung gespeichert. Grundlage ist die Bereitstellung der angeforderten Funktionen (Art. 6 Abs. 1 lit. b DSGVO). Wenn du eine Wohnung beobachtest, speichern wir die Kennung des Inserats, den zuletzt gesehenen Preis und das Datum. Wir schicken dir eine E-Mail, wenn der Preis sinkt oder das Inserat verschwindet. Du kannst das jederzeit in deinem Konto beenden.</p>
    <p>Favoriten, die du ohne Anmeldung speicherst, bleiben mit deinen Schritten und Angaben in deinem Browser. Wenn du angemeldet Favoriten speicherst oder in dein Konto verschiebst, speichern wir die Kennung oder Adresse des Inserats, den zuletzt gesehenen Preis, die Zeitpunkte sowie diese Schritte und Angaben, bis du den Favoriten entfernst oder dein Konto löschst (Art. 6 Abs. 1 lit. b). Angaben aus einem Exposé können eine genaue Adresse enthalten. Preis-E-Mails sind ausgeschaltet, bis du sie einschaltest. Dann schicken wir dir eine E-Mail, wenn sich der Angebotspreis eines Favoriten ändert. Du kannst sie für einzelne oder alle Favoriten ausschalten. Private Notizen und Fotos bleiben in deinem Browser. Wir erhalten sie nie.</p>
    <p>Die wöchentliche E-Mail ist freiwillig und zunächst ausgeschaltet. Mit deiner Einwilligung (Art. 6 Abs. 1 lit. a) wählen wir anhand deiner gespeicherten Suchen, beobachteten Wohnungen, bevorzugten Gegenden und deines Namens bis zu drei Kaufangebote aus und schicken sie dir donnerstags. Deinen Verlauf verwenden wir dafür nie. Bis zur Abmeldung speichern wir den Zeitpunkt der Einwilligung, den Tag der letzten E-Mail und Kennungen bereits gesendeter Angebote. Du kannst die Einwilligung im Konto oder über den Link in jeder E-Mail widerrufen.</p>
    <p>Der Verlauf ist freiwillig und zunächst ausgeschaltet. Mit deiner Einwilligung (lit. a) speichern wir Kennungen und Zeitpunkte der letzten 200 verschiedenen Inserate, die du hier öffnest oder teilst, auch wenn du aus unseren Genossenschaftslisten die Seite des Anbieters öffnest. Damit kennzeichnen wir sie in deinen Ergebnissen als angesehen oder geteilt. Hast du den Verlauf schon vor Einführung der Kennzeichnung eingeschaltet, speichern wir nur die letzten 20 geöffneten und zeigen keine Kennzeichnung, bis du sie einschaltest. Du kannst die Liste jederzeit leeren oder die Einwilligung im Konto widerrufen. Ausschalten löscht die Liste. Die Rechtmäßigkeit der bisherigen Verarbeitung bleibt unberührt. Wir lesen keinen Chrome-Browserverlauf aus.</p>
    <h3>Cookies und Betrieb</h3>
    <p>Eigene Cookies dienen gespeicherten Gastsuchen (ein Jahr ab dem letzten Speichern), der Google-Anmeldung (10 Minuten), Konto- und Pro-Sitzungen (je 30 Tage) und der Zuordnung nach der Zahlung (ein Tag). Blockieren schränkt diese Funktionen ein. Wir setzen keine Werbecookies. Dein Browser merkt sich außerdem deine zuletzt gewählten Filter, auch Budget, Eigenkapital oder Pendelziel, damit sie bei deiner Rückkehr wieder da sind. Öffnest du eine Suchseite ohne Filter im Link, sendet dein Browser sie an uns, um passende Wohnungen zu finden, wie bei selbst eingegebenen Filtern. Setze die Filter zurück oder lösche deine Browserdaten, um sie zu entfernen.</p>
    {!onVps && <p>Mit <a href="https://vercel.com/docs/analytics/privacy-policy">Vercel Web Analytics</a> zählen wir Besucher und Aufrufe öffentlicher Seiten ohne Analyse-Cookies. Vercel verwirft die Besucherkennung nach 24 Stunden. Aus der gemeldeten Seitenadresse entfernen wir Suchfilter, behalten aber die Kampagnenquelle bei.</p>}
    <p>Wir schätzen auch, wie viele Personen den Pro-Preis sehen und auf das Angebot klicken. Um Mehrfachzählungen zu vermeiden, bildet unser Server aus IP-Adresse, Browserkennung und einem täglich wechselnden Zufallsschlüssel einen temporären Code. Für diese Zählung speichern wir weder IP-Adresse noch Browserdaten. Code und Schlüssel verfallen kurz nach Mitternacht Wiener Zeit. Nur die Summen bleiben erhalten.</p>
    <p>Um zu sehen, welche Seiten bei der Wohnungssuche helfen, bilden wir nach demselben Verfahren einen separaten Code. Wir zählen die Art der Zugriffsquelle, die Kampagnenkennung des Links oder das soziale Netzwerk, aus dem er stammt, die erste öffentliche Seite und ihre Sprache, Klicks auf Anbieterlinks, neue Wartelisteneinträge, gestartete Zahlungen und Erstzahlungen. Suchbegriffe, Filter und Inseratskennungen erfassen wir dafür nicht. Ein Zufallscode im Arbeitsspeicher der Seite ordnet Klicks dem aktuellen Besuch zu. Ein Besuch endet nach 30 Minuten Inaktivität oder um Mitternacht Wiener Zeit. Ein Einmalcode ordnet die Zahlung bis zu 24 Stunden lang der Statistik des Besuchs zu. Danach bleiben nur Summen. Wir setzen dafür keine zusätzlichen Cookies. Sendet dein Browser „Do Not Track“ oder „Global Privacy Control“, entfällt diese Zählung.</p>
    <p>Administratoren können die Google Search Console verbinden. Sie sehen dann, bei welchen Suchanfragen unsere Seiten in den Google-Ergebnissen erscheinen und wie oft sie angeklickt werden. Wir zeigen die zusammengefassten Berichte auf Abruf an. Wir speichern die Suchbegriffe nicht in unserer Datenbank und ordnen sie weder einzelnen Besuchern noch Zahlungen zu. Nur wer die Verbindung als Administrator herstellt, erhält zwei zusätzliche Cookies zur Bestätigung (10 Minuten) und für den verschlüsselten Lesezugriff (bis zu einer Stunde).</p>
    <p>Hosting- und Datenbankanbieter verarbeiten Anfragen und gespeicherte Daten. Für Sicherheit und Nachfrageanalyse nutzen wir technische Protokolle, kurzzeitige Missbrauchszähler und aggregierte Kampagnenzahlen (berechtigte Interessen, lit. f). Die Zähler verfallen nach etwa zwei Stunden. Dauerhaft speichern wir nur Tagessummen der blockierten Anfragen und der kostenlosen MCP-Nutzung je Art des KI-Assistenten, ohne IP-Adressen oder Suchbegriffe. Karten und Bilder können IP-Adresse und angeforderten Ausschnitt oder Bild an OpenStreetMap, die Stadt Wien und Bildanbieter übermitteln.</p>
    <h3>Wohnungskauf</h3>
    <p>Für das einmalige MCP-Testkontingent bilden wir mit einem geheimen Schlüssel einen Code aus Ihrer IP-Adresse. Wir speichern den Code und die Anzahl der Abfragen, solange wir den Test anbieten. Die Einträge enthalten weder IP-Adressen noch Suchbegriffe. Wer dieselbe IP-Adresse nutzt, teilt sich das Kontingent.</p>
    <p>Die Website berechnet Ihre Eingaben in diesem Tab. Wenn Sie ein Inserat beobachten, speichert der Tab dessen Kennung, Bezeichnung und Ausgangsdaten, bis Sie es entfernen oder die Sitzung beenden. Der Käufer-MCP verarbeitet die Angaben für die Antwort, ohne die Belege zu speichern. Ihr KI-Dienst kann Nachrichten speichern. Verwenden Sie anonyme Kürzel und übermitteln Sie keine Originalunterlagen. Bei einer Anfrage zum Pilotprojekt speichern wir Ihre E-Mail-Adresse, die bestätigten Voraussetzungen, den vorgeschlagenen Preis und das Anfragedatum getrennt von Pro. Sie können die Anfrage bei uns zurückziehen.</p>
    <p>„Ask Muse“ auf der Seite einer Wohnung öffnet Muse, einen KI-Assistenten von Meta, mit einer Nachricht aus Inseratslink, Bezirk, Größe, Zimmerzahl und Preis. Deine Suche und Finanzierung sind nicht enthalten. Erst wenn du den Link anklickst, gehen Daten an Muse. Ab dann gilt die Datenschutzerklärung von Meta.</p>
    <h3>Pro und Kontakt</h3>
    <p>Für angeforderte Leistungen (lit. b) verarbeiten wir E-Mail, Sprache, Herkunft und Wünsche zur Warteliste, Suchaufträge, Empfänger, Zustellung, Abodaten und API-Nutzung. Stripe wickelt Zahlungen ab. E-Mail-Anbieter und Telegram stellen Nachrichten zu. Bei Feedback erhalten wir Nachricht und freiwillige Antwortadresse.</p>
    <p>Diese Daten benötigen wir für die jeweilige Anfrage oder das Abo. Pro-Suchaufträge löschst du unter <a href="/alerts">My alerts</a>. Jede E-Mail eines kostenlosen Alarms enthält einen Link, der den Alarm löscht. Unbestätigte kostenlose Alarme löschen wir nach sieben Tagen, sobald ein neuer angelegt wird. Kontaktiere uns zum Austragen aus der Warteliste. Wir behalten Unterlagen, solange sie für die Leistung, den Support oder Streitfälle erforderlich sind, und Abrechnungsdaten während gesetzlicher Fristen (lit. c). Anbieter können Daten außerhalb des EWR verarbeiten. Informationen zu Empfängerländern und Garantien erhältst du auf Anfrage.</p>
  </>;
}
