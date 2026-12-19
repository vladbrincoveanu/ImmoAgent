// Server only. Re-evaluate the advertised address on reads so old centre pins
// marked "exact" cannot bypass verification and old listings need no migration.
import manifest from '../data/vienna-index.json';
import { readAddressIndex } from './vienna-index';
import { DISTRICT_CENTROIDS, getDistrictCentroid } from './district-centroids';
import { districts } from './district-names';
import type { CoordinateSource, Coordinates } from './types';

type Index = Record<string, Record<string, [number, number]>>;
const { pinBounds } = manifest;
let streets: Index | undefined;
let retryAfter = 0;

function index(): Index {
  if (streets) return streets;
  if (Date.now() < retryAfter) return {};
  try {
    const data = readAddressIndex() as Index;
    const aliases = new Map<string, Index[string] | null>();
    for (const [key, houses] of Object.entries(data)) {
      const alias = key.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');
      if (!data[alias]) aliases.set(alias, aliases.has(alias) ? null : houses);
    }
    for (const [alias, houses] of aliases) if (houses) data[alias] = houses;
    streets = data;
    return streets;
  } catch (error) {
    // Keep serving approximate pins during a transient read failure, without
    // repeating disk access for every home in the response.
    retryAfter = Date.now() + 60_000;
    console.error('Vienna entrance index unavailable. Retrying in one minute.', error);
    return {};
  }
}

export const locationCredit = 'Datenquelle: Stadt Wien – data.wien.gv.at · CC BY 4.0 · adapted entrance points and street medians';

type Location = { coordinates: Coordinates | null; coordinate_source: CoordinateSource; entrance_label?: string; street_label?: string };
type Ad = Record<string, unknown>;

const clean = (text: string) => text.normalize().replace(/[–—‑]|--/g, '-').replace(/\s+/g, ' ').trim();
const streetKey = (name: string) => name.toLowerCase().replace(/ß/g, 'ss')
  .replace(/str\.$/, 'strasse').replace(/([ -])g\.$/, '$1gasse').replace(/[\s.-]/g, '');

const knownStreet = (key: string) => Object.keys(DISTRICT_CENTROIDS).some(code => index()[code + key]);

function headlineAddress(title: unknown, postcode: string) {
  // A project headline can complete a known street. Without a street in the
  // address field, require the headline itself to include the postcode too.
  if (typeof title !== 'string' || title.length > 300) return null;
  const text = clean(title);
  const match = text.match(/^["„“]*(?:\d{4} Wien,? )?(?:(?:Neubau|Wohnoase) )?([a-zäöüß. -]+?) (\d{1,3}[a-z]?(?:-\d{1,3}[a-z]?)?)(?=$|["“”|]| [|#]| - [^0-9]|, \d{4} Wien\b)/i);
  if (!match) return null;
  const codes = Array.from(text.matchAll(/\b(\d{4}) Wien\b/gi));
  const remaining = text.slice(match[0].length);
  const numbered = Array.from(remaining.matchAll(/(?<!\w)(?=([a-zäöüß. -]+) \d)/gi));
  if (codes.some(m => m[1] !== postcode) || numbered.some(m => knownStreet(streetKey(m[1]))) ||
      /(?:gasse|stra(?:ße|sse)|str\.|weg|platz|allee|ring|zeile) \d/i.test(remaining)) {
    return { street: '', number: '', hasPostcode: false };
  }
  return { street: match[1], number: match[2].toLowerCase(), hasPostcode: codes.length > 0 };
}

// Strip only known unit and floor suffixes, never an arbitrary second address.
const unitSuffix = /(?:(?: | ?[,/] ?)(?:Top|Stiege|Stg\.?|Haus|Apartment|Wohnung|Whg\.?|Tür|Tuer) ?\d+[a-z]?| ?\/ ?(?:\d+[a-z]?(?:[.-]\d+[a-z]?)?|K\d{1,3}|EG|DG|OG)| - (?:EG|DG|OG)(?: - Wohnheim)?)$/i;

// Mirrors Project/Application/helpers/vienna_addresses.py.
function matchAddress(address: unknown, postcode: string, title: unknown): Location | null {
  if (address != null && (typeof address !== 'string' || address.length > 250)) return null;
  let text = clean(address ?? '');
  if (text.match(/\b\d{4}\b/g)?.some(code => code !== postcode)) return null;
  // Strip Willhaben’s district label only when the postcode, number and name agree.
  const districtNumber = Number(postcode.slice(1, 3));
  const district = postcode + ' Wien, ' + districtNumber + '. Bezirk, ' + districts[districtNumber - 1];
  if (text === district || text.endsWith(' ' + district)) text = text.slice(0, -district.length);
  let line = text.replace(/\b\d{4}\b(?: Wien\b)?/gi, '').replace(/^[ ,]+|[ ,]+$/g, '');
  const headline = headlineAddress(title, postcode);
  if (!line) {
    if (!headline?.hasPostcode) return null;
    line = headline.street;
  }
  while (unitSuffix.test(line)) line = line.replace(unitSuffix, '');
  const match = line.match(/^([^,;/]+?) (\d+(?: ?[a-z])?(?: ?- ?\d+(?: ?[a-z])?)?)$/i);
  const street = match?.[1] ?? line;
  const streets = index();
  const houses = streets[postcode + streetKey(street)];
  if (!houses) return null;
  let number = match?.[2].toLowerCase().replace(/ /g, '') ?? '';
  if (headline) {
    const candidate = streetKey(headline.street);
    if (streets[postcode + candidate] === houses) {
      number = !number || number === headline.number ? headline.number : '';
    } else if (!candidate || knownStreet(candidate) || /(?:gasse|strasse|weg|platz|allee|ring|zeile)$/.test(candidate)) {
      number = '';
    }
  }
  const entrance = number && houses[number];
  if (entrance) return {
    coordinate_source: 'exact', coordinates: { lat: entrance[0], lon: entrance[1] },
    entrance_label: street + ' ' + number.toUpperCase() + ', ' + postcode + ' Wien',
  };

  // Two distinct entrances can narrow a long street, never verify one door.
  let [lat, lon] = houses[''];
  let label = street;
  if (number.includes('-')) {
    const [first, last] = number.split('-').map(n => houses[n]);
    if (first && last) {
      label += ' ' + number.toUpperCase();
      lat = (first[0] + last[0]) / 2;
      lon = (first[1] + last[1]) / 2;
    }
  }
  return { coordinates: { lat, lon }, coordinate_source: 'street', street_label: label + ', ' + postcode + ' Wien' };
}

export function listingLocation(ad: Ad): Location {
  const zip = ad.bezirk == null || ad.bezirk === ''
    ? (typeof ad.address === 'string' && ad.address.length <= 250 && ad.address.match(/\b\d{4}\b/)?.[0]) || ''
    : typeof ad.bezirk === 'string' || typeof ad.bezirk === 'number' ? String(ad.bezirk) : '';
  const district = getDistrictCentroid(zip);
  if (!district) return { coordinates: null, coordinate_source: 'none' };
  const match = matchAddress(ad.address, zip, ad.title);
  const source = ad.coordinate_source;
  // Only an entrance can override a valid publisher pin. A known street
  // still provides better evidence than a nearby station.
  if (match && (match.coordinate_source === 'exact' || source !== 'publisher')) return match;

  if ((source === 'publisher' || source === 'landmark') && ad.coordinates && typeof ad.coordinates === 'object') {
    const { lat, lon } = ad.coordinates as Partial<Coordinates>;
    if (typeof lat === 'number' && typeof lon === 'number' &&
        lat >= pinBounds.south && lat <= pinBounds.north && lon >= pinBounds.west && lon <= pinBounds.east) {
      return { coordinates: { lat, lon }, coordinate_source: source, street_label: match?.street_label };
    }
  }
  return match ?? { coordinates: district, coordinate_source: 'district' };
}
