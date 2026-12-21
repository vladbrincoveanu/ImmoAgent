import life from '@/data/vienna-life.json';
import places from '@/data/vienna-places.json';
import markets from '@/public/vienna-supermarkets.json';
import type { Places, Transit } from '@/lib/types';
import { displayDistance } from './TransitDistances';

export type AreaHome = {
  id: string; label: string; rooms: number; area: number; price: number; transit: Transit; places: Places;
};

const walk = '/dashboard?' + new URLSearchParams({
  dest_name: 'Stephansplatz (city center)', dest_lat: '48.2082', dest_lon: '16.3738', max_commute: '30',
});

// Every number comes from the bundled city data, so the page cannot claim more than the app holds.
export function AreaProof({ home, german: de = false }: { home?: AreaHome; german?: boolean }) {
  const lang = de ? 'de-AT' : 'en-GB';
  const count = (rows: unknown[]) => rows.length.toLocaleString(lang);
  const facts = de ? [
    ['/dashboard/map', 'Was in der Nähe jeder Wohnung liegt',
      `${count(markets.supermarket)} Supermärkte, ${count(places.pharmacy)} Apotheken, ${count(places.primary_school)} öffentliche Volksschulen, ${count(places.kindergarten)} Kindergärten, ${count(places.park)} Parks und ${count(places.playground)} Spielplätze, dazu die Haltestellen der Wiener Linien mit ihren Linien.`],
    [walk, 'Wohnungen in Gehweite zu deinem Ziel',
      'Wähl ein Ziel wie Stephansplatz oder Hauptbahnhof und leg fest, wie lange du höchstens gehen willst.'],
    ['/dashboard/location', 'Luftqualität auf der Stadtkarte',
      `Jahresmittel für NO₂, PM2,5 und PM10 von ${count(life.air)} Messstellen der Stadt Wien, dazu eine Lagebewertung für jede Wiener Adresse.`],
    ['/dashboard?below_avg_pct=10', 'Preis im Vergleich zum Bezirk',
      'Der Quadratmeterpreis jeder Wohnung neben dem Bezirksschnitt. Filter nach Abschlag, Energieklasse, Baujahr, Zimmern und provisionsfreien Angeboten.'],
  ] : [
    ['/dashboard/map', 'Nearby places for each home',
      `${count(markets.supermarket)} supermarkets, ${count(places.pharmacy)} pharmacies, ${count(places.primary_school)} public primary schools, ${count(places.kindergarten)} kindergartens, ${count(places.park)} parks and ${count(places.playground)} playgrounds, plus Wiener Linien stops with their lines.`],
    [walk, 'Homes within a walk of your destination',
      'Pick a place such as Stephansplatz or Hauptbahnhof and set the longest walk you accept.'],
    ['/dashboard/location', 'Air quality on a city map',
      `NO₂, PM2.5 and PM10 annual averages from ${count(life.air)} Stadt Wien measuring stations, next to a location score for any Vienna address.`],
    ['/dashboard?below_avg_pct=10', 'Price against the district',
      'Each home’s price per m² next to its district average. Filter by discount, energy class, year built, rooms and commission-free offers.'],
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
          ? 'Steht im Inserat eine Adresse, messen wir vom Hauseingang zu den nächsten Haltestellen, Geschäften, Schulen und Parks. Mit denselben Daten filterst du Wohnungen und vergleichst Gegenden in Wien.'
          : 'Where a listing gives an address, we measure from the building entrance to the nearest stops, shops, schools and parks. The same data lets you filter homes and compare parts of Vienna.'}</p>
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
            {home.rooms.toLocaleString(lang)} {de ? 'Zimmer' : home.rooms === 1 ? 'room' : 'rooms'} · {Math.round(home.area)} m² ·{' '}
            {home.price.toLocaleString(lang, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })}
          </span>
        </figcaption>
        <dl>
          {rows.map(([label, place]) => <div key={label}>
            <dt>{label}</dt>
            <dd>{place.name}{'lines' in place && <small> {place.lines}</small>}</dd>
            <dd>{displayDistance(place.distance_m, false)}</dd>
          </div>)}
        </dl>
        <p>{de ? 'Luftlinie vom Hauseingang. Daten: Stadt Wien, Wiener Linien, OpenStreetMap.'
          : 'Straight-line distance from the building entrance. Data: Stadt Wien, Wiener Linien, OpenStreetMap.'}</p>
      </figure>}
    </section>
  );
}
