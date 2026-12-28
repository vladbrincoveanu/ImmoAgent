import type { CSSProperties } from 'react';
import life from '@/data/vienna-life.json';
import places from '@/data/vienna-places.json';
import markets from '@/public/vienna-supermarkets.json';
import { showLocation } from '@/lib/site';
import type { Places, Transit } from '@/lib/types';
import { Arrow } from './Arrow';
import { displayDistance } from './TransitDistances';

export type AreaHome = {
  id: string; label: string; rooms: number; price: number; transit: Transit; places: Places;
};

const walk = '/dashboard?' + new URLSearchParams({
  dest_name: 'Stephansplatz (city center)', dest_lat: '48.2082', dest_lon: '16.3738', max_commute: '30',
});

// Every number comes from the bundled city data, so the page cannot claim more than the app holds.
export function AreaProof({ home, german: de = false }: { home?: AreaHome; german?: boolean }) {
  // de-AT writes 1 082 and puts € first. The rest of the page uses 1.082 and a trailing €.
  const lang = de ? 'de-DE' : 'en-GB';
  const count = (rows: unknown[]) => rows.length.toLocaleString(lang);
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
      'Zeig nur Wohnungen, deren Angebotspreis pro m² unter dem mittleren Angebotspreis (Median) ihres Bezirks liegt. Dazu Filter nach Energieklasse, Baujahr, Zimmern und provisionsfreien Angeboten.'],
  ] : [
    ['/dashboard/map', 'Browse homes on the map',
      `For homes we can locate, the listing details show the nearest of ${count(markets.supermarket)} supermarkets, ${count(places.pharmacy)} pharmacies, ${count(places.primary_school)} public primary schools, ${count(places.kindergarten)} kindergartens, ${count(places.park)} parks and ${count(places.playground)} playgrounds, plus Wiener Linien stops with their lines.`],
    [walk, 'Homes within a walk of your destination',
      'Pick a place such as Stephansplatz or Hauptbahnhof and set the longest walk you accept. Walking times are straight-line estimates.'],
    ['/dashboard/location', 'Air quality on a city map',
      `Switch on Air levels to see annual averages for NO₂ from ${count(life.air)} Stadt Wien measuring stations and for PM2.5 and PM10 from ${particles}, next to a location score for the address you enter.`],
    ['/dashboard?below_avg_pct=10', 'Price against the district',
      'Show only homes whose asking price per m² is below their district’s median asking price. You can also filter by energy class, year built, rooms and commission-free offers.'],
  ];
  const rows = home && ([
    ['U-Bahn', home.transit.metro], [de ? 'Straßenbahn' : 'Tram', home.transit.tram],
    [de ? 'Supermarkt' : 'Supermarket', home.places.supermarket!],
    [de ? 'Volksschule' : 'Primary school', home.places.primary_school],
    [de ? 'Apotheke' : 'Pharmacy', home.places.pharmacy], ['Park', home.places.park],
  ] as const).toSorted((a, b) => a[1].distance_m - b[1].distance_m);
  const farthest = rows ? rows.at(-1)![1].distance_m : 1;
  return (
    <section className="wrap area-proof" id="area">
      <div className="area-lead">
        <h2>{de ? 'Prüf die Gegend, bevor du besichtigst' : 'Check the area before you book a viewing'}</h2>
        <p className="pro-lead">{de
          ? 'Wie weit ist es zum Einkaufen oder zur Schule? Bei bestätigter Adresse messen wir vom Hauseingang. Ist die Lage nur ungefähr bekannt, zeigen wir das im Inserat an.'
          : 'How far is the school run or the trip for groceries? We measure from the entrance when we can verify it. If we only know the street or an approximate location, the listing says so.'}</p>
      </div>
      {rows && <figure className="area-example">
        <figcaption>
          <a href={'/dashboard/listings/' + home.id}>{home.label} <Arrow /></a>
          <span>
            {home.rooms.toLocaleString(lang)} {de ? 'Zimmer' : home.rooms === 1 ? 'room' : 'rooms'} ·{' '}
            {home.price.toLocaleString(lang, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })}
          </span>
        </figcaption>
        <dl>
          {rows.map(([label, place]) => <div key={label}>
            <dt>{label} <b>{place.name}{'lines' in place && <small> {place.lines}</small>}</b></dt>
            <dd style={{ '--at': place.distance_m / farthest } as CSSProperties}>{displayDistance(place.distance_m, false).replace('.', de ? ',' : '.')}</dd>
          </div>)}
        </dl>
        <p>{de ? 'Luftlinie vom Hauseingang. Daten: Stadt Wien, Wiener Linien, OpenStreetMap.'
          : 'Straight-line distance from the building entrance. Data: Stadt Wien, Wiener Linien, OpenStreetMap.'}</p>
      </figure>}
      <dl className="area-facts">
        {facts.filter(([href]) => showLocation || href !== '/dashboard/location').map(([href, title, text]) => <div key={href}>
          <dt><a href={href}>{title} <Arrow /></a></dt>
          <dd>{text}</dd>
        </div>)}
      </dl>
    </section>
  );
}
