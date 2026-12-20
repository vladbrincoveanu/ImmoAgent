// Server only. Re-evaluate the advertised address on reads so old centre pins
// marked "exact" cannot bypass verification and old listings need no migration.
import manifest from '../data/vienna-index.json';
import { readAddressIndex } from './vienna-index';
import { DISTRICT_CENTROIDS, getDistrictCentroid } from './district-centroids';
import { districts } from './district-names';
import type { CoordinateSource, Coordinates } from './types';

type Index = Record<string, Record<string, [number, number]>>;
type AddressIndex = { streets: Index; boundaries: Record<string, number[][][]> };
const { pinBounds } = manifest;
const unaccented = (key: string) => key.replace(/á/g, 'a').replace(/[éèë]/g, 'e');
let cached: AddressIndex | undefined;
let retryAfter = 0;

function index(): AddressIndex | undefined {
  if (cached) return cached;
  if (Date.now() < retryAfter) return;
  try {
    const loaded = readAddressIndex() as AddressIndex;
    const data = loaded.streets;
    const aliases = new Map<string, Index[string] | null>();
    for (const [key, houses] of Object.entries(data)) {
      const alias = unaccented(key).replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');
      if (!data[alias]) aliases.set(alias, aliases.has(alias) ? null : houses);
    }
    for (const [alias, houses] of aliases) if (houses) data[alias] = houses;
    cached = loaded;
    return cached;
  } catch (error) {
    // Keep serving approximate pins during a transient read failure, without
    // repeating disk access for every home in the response.
    retryAfter = Date.now() + 60_000;
    console.error('Vienna entrance index unavailable. Retrying in one minute.', error);
  }
}

export const locationCredit = 'Datenquelle: Stadt Wien – data.wien.gv.at · CC BY 4.0 · adapted entrance points and street medians';

type Location = { coordinates: Coordinates | null; coordinate_source: CoordinateSource; entrance_label?: string; street_label?: string };
type Ad = Record<string, unknown>;

const clean = (text: string) => text.normalize().replace(/[–—‑]|--/g, '-').replace(/\s+/g, ' ').trim();
const streetKey = (name: string) => name.toLowerCase().replace(/ß/g, 'ss')
  .replace(/str\.$/, 'strasse').replace(/([ -])g\.$/, '$1gasse').replace(/[\s.-]/g, '');

const streetHouses = (code: string, key: string) => {
  const streets = index()?.streets;
  return streets?.[code + key] ?? streets?.[code + unaccented(key)];
};
const knownStreet = (key: string) => Object.keys(DISTRICT_CENTROIDS).some(code => streetHouses(code, key));

const otherLocation = /(?:kontakt|büro|makler|besichtigung|treffpunkt|office|schule|kindergarten|supermarkt|apotheke|haltestelle|station)\b/i;
const nearby = /(?:^|[^a-zäöüß])(?:nähe|nahe|unweit|gegenüber|nächst|neben|near)\b/i;

// Portal district metadata is usable only if the number AND name agree.
function districtPostcode(line: string): string {
  const normalized = line.toLowerCase().replace(/&auml;/g, 'ä').replace(/&ouml;/g, 'ö').replace(/&uuml;/g, 'ü').replace(/&szlig;/g, 'ß');
  const match = normalized.match(/^(?:wien, ?)?(\d{1,2})\. bezirk, ?(.+)$/);
  if (!match || match[2] !== districts[Number(match[1]) - 1]?.toLowerCase()) return '';
  return String(1000 + Number(match[1]) * 10);
}

function addressPostcode(address: unknown): string {
  if (typeof address !== 'string' || address.length > 250) return '';
  return address.match(/\b\d{4}\b/)?.[0] ?? districtPostcode(clean(address));
}

function conflictingDistrict(text: string, postcode: string) {
  return Array.from(text.matchAll(/\b(\d{4}) Wien\b/gi)).some(m => m[1] !== postcode)
    || Array.from(text.matchAll(/\b(\d{1,2})\. Bezirk\b/gi)).some(m => Number(m[1]) !== Number(postcode.slice(1, 3)));
}

function numberedStreet(text: string) {
  const names = Array.from(text.matchAll(/(?<!\w)(?=([a-zäöüßáéèë.]+(?:[ -][a-zäöüßáéèë.]+)*) \d)/gi));
  return /(?:gasse|stra(?:ße|sse)|str\.|weg|platz|allee|ring|zeile) \d/i.test(text)
    || names.some(m => knownStreet(streetKey(m[1])));
}

function streetNames(text: string) {
  return text.split(/ ?\|+ ?| - |: /).map(segment => {
    const name = segment.split(/ (?:in der|an der|am) /i).at(-1)!;
    // The caller rejects conflicting postcodes before checking segments.
    return name.replace(/^["„“”!]*\d{4} Wien,? |, ?\d{4} Wien["„“”!]*$/gi, '').replace(/^["„“”!]+|["„“”!]+$/g, '');
  }).filter(name => name && knownStreet(streetKey(name)));
}

// A standalone project address may come first or follow a separator. A dash
// before another number can start a range, except for a postcode or room count.
function headlineAddress(text: string, postcode: string) {
  const match = text.match(/(?:^| \|+ ?| - | in der | an der )["„“]*(?:\d{4} Wien,? )?(?:(?:Neubau|Wohnoase|Lebensraum) )?([a-zäöüßáéèë.]+(?:[ -][a-zäöüßáéèë.]+)*) (\d{1,3}[a-z]?(?:-\d{1,3}[a-z]?| ?- ?[a-z])?)(?=$|["“”|]| [|#]| ?: | ?- (?![a-z](?:[^a-zäöüßáéèë0-9]|$))(?:[^0-9]|\d+-Zi(?:mmer)?\b|\d{4} Wien\b)|, \d{4} Wien\b)/i);
  if (!match) return null;
  const before = text.slice(0, match.index);
  const after = text.slice(before.length + match[0].length);

  // Check both sides for competing streets across all of Vienna.
  const remaining = before + '|' + after.replace(/^ ?[-:] /, '');
  const street = match[1].split(/ (?:in der|an der) /i).at(-1)!;
  const houses = streetHouses(postcode, streetKey(street));
  if (conflictingDistrict(text, postcode) || numberedStreet(remaining) ||
      streetNames(remaining).some(name => !houses || streetHouses(postcode, streetKey(name)) !== houses) ||
      /^ ?\|+ ?\d{1,3}[a-z]?(?:$| ?\|)/i.test(after)) {
    return { street: '', number: '', hasPostcode: false };
  }
  // An earlier sentence may advertise proximity to transit. It cannot
  // qualify an address immediately introduced as a nearby place or office.
  const context = before + ' ' + match[1];
  if (otherLocation.test(context) || nearby.test(context.split(/[!|]/).at(-1)!)) return null;
  return { street, number: match[2].toLowerCase().replace(/ /g, ''), hasPostcode: /\b\d{4} Wien\b/i.test(text) };
}

// An explicit street or square may refine a district pin, never a doorway.
// Do not use station names, directions, or "near ..." as property addresses.
function headlineStreet(text: string, postcode: string) {
  if (conflictingDistrict(text, postcode) || otherLocation.test(text) || nearby.test(text)) return null;
  const names = streetNames(text);
  if (names.length !== 1 || numberedStreet(text)) return null;
  return /(?:gasse|straße|strasse|platz|allee|zeile|weg|ring)$/i.test(names[0])
    && streetHouses(postcode, streetKey(names[0])) ? names[0] : null;
}

// Strip only known unit and floor suffixes, never an arbitrary second address.
const unitSuffix = /(?:(?: | ?[,/] ?)(?:Stg\.? ?\d+ ?\| ?|Top|Stiege|Stg\.?|Haus|Apartment|Wohnung|Whg\.?|Tür|Tuer) ?\d+[a-z]?| ?\/ ?(?:\d+[a-z]?(?:[.-]\d+[a-z]?)?|K\d{1,3}|RDB|EG|DG|OG)| - (?:EG|DG|OG)(?: - Wohnheim)?)$/i;

// Mirrors Project/Application/helpers/vienna_addresses.py.
function matchAddress(address: unknown, postcode: string, title: unknown, publisher?: Coordinates): Location | null {
  if (address != null && (typeof address !== 'string' || address.length > 250)) return null;
  const text = clean(address ?? '');
  if (text.match(/\b\d{4}\b/g)?.some(code => code !== postcode)) return null;
  const districtNumber = Number(postcode.slice(1, 3));
  const name = districts[districtNumber - 1];
  // Strip a locality appended to a street only when all supplied parts agree.
  const suffix = new RegExp(' ' + postcode + ' Wien, ?(?:0?' + districtNumber + '\\. Bezirk, ?)?' + name + '$', 'i');
  let line = text.replace(suffix, '')
    .replace(/\b\d{4}\b(?: Wien\b)?/gi, '').replace(/^[ ,]+|[ ,]+$/g, '');
  const heading = typeof title === 'string' && title.length <= 300 ? clean(title) : '';
  const headline = headlineAddress(heading, postcode);
  const named = districtPostcode(line) === postcode;
  const fromTitle = !line || named || line.toLowerCase() === name.toLowerCase();
  if (fromTitle) {
    if (headline) {
      if (!headline.street || (!named && !headline.hasPostcode)) return null;
      line = headline.street;
    } else {
      const street = !publisher && headlineStreet(heading, postcode);
      if (!street) return null;
      line = street;
    }
  }
  while (unitSuffix.test(line)) line = line.replace(unitSuffix, '');
  // Compact street abbreviations and letter ranges still have to match a
  // single registered key. "2 A-C" must not resolve to the separate door 2.
  line = line.replace(/^Landstr\. Hauptstr\. *(?=\d)/i, 'Landstraßer Hauptstraße ')
    .replace(/ (\d+) ?([a-z]) ?- ?([a-z])$/i, ' $1$2-$1$3');
  const match = line.match(/^([^,;/]+?) (\d+(?: ?[a-z])?(?: ?- ?\d+(?: ?[a-z])?)?)$/i);
  const street = match?.[1] ?? line;
  const houses = streetHouses(postcode, streetKey(street));
  if (!houses) return null;
  let number = match?.[2].toLowerCase().replace(/ /g, '') ?? '';
  if (headline) {
    const candidate = streetKey(headline.street);
    if (streetHouses(postcode, candidate) === houses) {
      number = !number || number === headline.number ? headline.number : '';
    } else if (!candidate || knownStreet(candidate) || /(?:gasse|strasse|weg|platz|allee|ring|zeile)$/.test(candidate)) {
      number = '';
    }
  }
  let entrance = number && houses[number];
  // Use local metres per degree to veto a conflicting headline number.
  // Never snap a publisher pin to the nearest entrance.
  if (!match && publisher && entrance &&
      Math.hypot((entrance[0] - publisher.lat) * 111200, (entrance[1] - publisher.lon) * 74300) > 250) {
    number = '';
    entrance = '';
  }
  if (fromTitle && publisher && !entrance) return null;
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

// Mirror publisher_in_district on import. Tolerate small offsets without
// moving the pin or treating proximity as evidence of an entrance.
function publisherInDistrict(zip: string, lat: number, lon: number): boolean {
  let inside = false;
  for (const ring of index()?.boundaries[zip] ?? []) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1];
      const [x2, y2] = ring[i];
      // Eastward ray crossings, plus distance to the closest point on this edge in local metres.
      if ((y1 > lat) !== (y2 > lat) && lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) inside = !inside;
      const dx = (x2 - x1) * 74300, dy = (y2 - y1) * 111200;
      const px = (lon - x1) * 74300, py = (lat - y1) * 111200;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(px - t * dx, py - t * dy) <= pinBounds.districtBufferM) return true;
    }
  }
  return inside;
}

export function listingLocation(ad: Ad): Location {
  const zip = ad.bezirk == null || ad.bezirk === ''
    ? addressPostcode(ad.address)
    : typeof ad.bezirk === 'string' || typeof ad.bezirk === 'number' ? String(ad.bezirk) : '';
  const district = getDistrictCentroid(zip);
  if (!district) return { coordinates: null, coordinate_source: 'none' };
  const source = ad.coordinate_source;
  let pin: Coordinates | undefined;
  if ((source === 'publisher' || source === 'landmark') && ad.coordinates && typeof ad.coordinates === 'object') {
    const { lat, lon } = ad.coordinates as Partial<Coordinates>;
    if (typeof lat === 'number' && typeof lon === 'number' &&
        lat >= pinBounds.south && lat <= pinBounds.north && lon >= pinBounds.west && lon <= pinBounds.east &&
        (source !== 'publisher' || publisherInDistrict(zip, lat, lon))) {
      pin = { lat, lon };
    }
  }
  const match = matchAddress(ad.address, zip, ad.title, source === 'publisher' ? pin : undefined);
  if (match && (match.coordinate_source === 'exact' || source !== 'publisher' || !pin)) return match;
  if (pin && (source === 'publisher' || source === 'landmark')) {
    return { coordinates: pin, coordinate_source: source, street_label: match?.street_label };
  }
  return { coordinates: district, coordinate_source: 'district' };
}

// Standalone searches have no listing metadata to disambiguate a street.
// Require a registered number and return every match when the postcode is absent.
export function findEntrances(input: string) {
  if (typeof input !== 'string' || input.length > 200) return [];
  const address = clean(input).replace(/[, ]+(?:Österreich|Oesterreich|Austria)$/i, '')
    .replace(/\bVienna\b/gi, 'Wien')
    .replace(/^Wien[, ]+/i, '').replace(/[, ]+Wien$/i, '');
  if (!address || !/\d/.test(address)) return [];
  const code = addressPostcode(address);
  const postcodes = Object.keys(DISTRICT_CENTROIDS).filter(zip => !code || zip === code);
  if (!index()) throw new Error('Vienna entrance index unavailable');
  return postcodes.flatMap(zip => {
    const pin = matchAddress(address, zip, undefined);
    if (!pin?.entrance_label || !pin.coordinates) return [];
    return [{ ...pin.coordinates, code: zip, label: pin.entrance_label }];
  });
}
