import life from '@/data/vienna-life.json';
import places from '@/data/vienna-places.json';
import markets from '@/public/vienna-supermarkets.json';
import type { Places, Transit } from '@/lib/types';
import { displayDistance } from './TransitDistances';

export type AreaHome = {
  id: string; label: string; rooms: number; price: number; transit: Transit; places: Places;
};

const walk = '/dashboard?' + new URLSearchParams({
  dest_name: 'Stephansplatz (city center)', dest_lat: '48.2082', dest_lon: '16.3738', max_commute: '30',
});

// Every number comes from the bundled city data, so the page cannot claim more than the app holds.
export function AreaProof({ home, german: de = false }: { home?: AreaHome; german?: boolean }) {
  const lang = de ? 'de-AT' : 'en-GB';
  // de-AT writes 1 082 outside currency. The prices beside it use a dot, so the counts do too.
  const count = (rows: unknown[]) => rows.length.toLocaleString(de ? 'de-DE' : lang);
  // Three of the stations report no particles, so the two counts differ.
  const particles = count(life.air.filter(station => station.pm25 != null));
  const facts = de ? [
    ['/dashboard/map', 'Wohnungen auf der Karte ansehen',
      `Bei Wohnungen, die wir verorten können, zeigen die Details die nächsten von ${count(markets.supermarket)} Supermärkten, ${count(places.pharmacy)} Apotheken, ${count(places.primary_school)} öffentlichen Volksschulen, ${count(places.kindergarten)} Kindergärten, ${count(places.park)} Parks und ${count(places.playground)} Spielplätzen, dazu die Haltestellen der Wiener Linien mit ihren Linien.`],
    [walk, 'Wohnungen in Gehweite zu deinem Ziel',
      'Wähl ein Ziel wie Stephansplatz oder Hauptbahnhof und leg fest, wie lange du höchstens gehen willst. Wir schätzen die Gehzeit anhand der Luftlinie.'],
    ['/dashboard/location', 'Luftqualität auf der Stadtkarte',
      `Schalte „Air levels“ ein und sieh die Jahresmittel für NO₂ von ${count(life.air)} Messstellen der Stadt Wien und für PM2,5 und PM10 von ${particles}, dazu eine Lagebewertung für die Adresse, die du eingibst.`],
    ['/dashboard?below_avg_pct=10', 'Preis im Vergleich zum Bezirk',
      'Zeig nur Wohnungen, deren Kaufpreis unter dem Schnitt ihres Bezirks liegt. Dazu Filter nach Energieklasse, Baujahr, Zimmern und provisionsfreien Angeboten.'],
  ] : [
    ['/dashboard/map', 'Browse homes on the map',
      `For homes we can locate, the listing details show the nearest of ${count(markets.supermarket)} supermarkets, ${count(places.pharmacy)} pharmacies, ${count(places.primary_school)} public primary schools, ${count(places.kindergarten)} kindergartens, ${count(places.park)} parks and ${count(places.playground)} playgrounds, plus Wiener Linien stops with their lines.`],
    [walk, 'Homes within a walk of your destination',
      'Pick a place such as Stephansplatz or Hauptbahnhof and set the longest walk you accept. Walking times are straight-line estimates.'],
    ['/dashboard/location', 'Air quality on a city map',
      `Switch on Air levels to see annual averages for NO₂ from ${count(life.air)} Stadt Wien measuring stations and for PM2.5 and PM10 from ${particles}, next to a location score for the address you enter.`],
    ['/dashboard?below_avg_pct=10', 'Price against the district',
      'Show only homes whose asking price is below their district’s average. You can also filter by energy class, year built, rooms and commission-free offers.'],
  ];
  const rows = home && [
    ['U-Bahn', home.transit.metro], [de ? 'Straßenbahn' : 'Tram', home.transit.tram],
    [de ? 'Supermarkt' : 'Supermarket', home.places.supermarket!],
    [de ? 'Volksschule' : 'Primary school', home.places.primary_school],
    [de ? 'Apotheke' : 'Pharmacy', home.places.pharmacy], ['Park', home.places.park],
  ] as const;
  return (
    <section className="wrap area-proof" id="area">
      <div>
        <h2>{de ? 'Prüf die Gegend, bevor du besichtigst' : 'Check the area before you book a viewing'}</h2>
        <p className="pro-lead">{de
          ? 'Können wir den Hauseingang einer Wohnung bestätigen, messen wir von dort zu den nächsten Haltestellen, Geschäften, Schulen und Parks. Mit denselben Daten filterst du Wohnungen und vergleichst Gegenden in Wien.'
          : 'When we can verify a home’s building entrance, we measure from it to the nearest stops, shops, schools and parks. The same data lets you filter homes and compare parts of Vienna.'}</p>
        <dl className="area-facts">
          {facts.map(([href, title, text]) => <div key={href}>
            <dt><a href={href}>{title} <span aria-hidden="true">↗</span></a></dt>
            <dd>{text}</dd>
          </div>)}
        </dl>
      </div>
      {rows && <figure className="pro-example area-example">
        <figcaption>
          <small>{de ? 'Ein aktuelles Kaufangebot' : 'A home listed now'}</small>
          <a href={'/dashboard/listings/' + home.id}>{home.label} <span aria-hidden="true">↗</span></a>
          <span>
            {home.rooms.toLocaleString(lang)} {de ? 'Zimmer' : home.rooms === 1 ? 'room' : 'rooms'} ·{' '}
            {home.price.toLocaleString(lang, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })}
          </span>
        </figcaption>
        <dl>
          {rows.map(([label, place]) => <div key={label}>
            <dt>{label}</dt>
            <dd>{place.name}{'lines' in place && <small> {place.lines}</small>}</dd>
            <dd>{displayDistance(place.distance_m, false).replace('.', de ? ',' : '.')}</dd>
          </div>)}
        </dl>
        <p>{de ? 'Luftlinie vom Hauseingang. Daten: Stadt Wien, Wiener Linien, OpenStreetMap.'
          : 'Straight-line distance from the building entrance. Data: Stadt Wien, Wiener Linien, OpenStreetMap.'}</p>
      </figure>}
    </section>
  );
}
