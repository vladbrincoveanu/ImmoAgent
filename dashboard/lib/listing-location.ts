// Server only. Re-evaluate the advertised address on reads so old centre pins
// marked "exact" cannot bypass verification and old listings need no migration.
import manifest from '../data/vienna-index.json';
import { readAddressIndex } from './vienna-index';
import { getDistrictCentroid } from './district-centroids';
import type { CoordinateSource, Coordinates } from './types';

type Index = Record<string, Record<string, [number, number]>>;
const { pinBounds } = manifest;
let streets: Index | undefined;
let retryAfter = 0;

function index(): Index {
  if (streets) return streets;
  if (Date.now() < retryAfter) return {};
  try {
    streets = readAddressIndex() as Index;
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

type Location = { coordinates: Coordinates | null; coordinate_source: CoordinateSource; entrance_label?: string };
type Ad = Record<string, unknown>;

const normalise = (value: string) => value.toLowerCase().replace(/ß/g, 'ss').replace(/[–—]/g, '-');
const streetKey = (name: string) => name.replace(/str\.$/, 'strasse').replace(/[\s.-]/g, '');

function headlineNumber(title: unknown, postcode: string, street: string, number: string) {
  if (typeof title !== 'string') return number;
  const text = normalise(title.slice(0, 300));
  const leading = text.match(/^[\s"„“]*(?:(?:neubau|wohnoase) )?([a-zäöü. -]+?) (\d+[a-z]?(?:-\d+[a-z]?)?)(?=$|["“”|]| \|| - [^0-9]|, \d{4} wien)/);
  if (!leading) return number;
  if (Array.from(text.matchAll(/\b(\d{4})\s+wien\b/g)).some(m => m[1] !== postcode)) return '';
  const candidate = streetKey(leading[1]);
  if (candidate === street) return !number || leading[2] === number ? leading[2] : '';
  return /(?:gasse|strasse|weg|platz|allee|ring|zeile)$/.test(candidate) ? '' : number;
}

// Mirrors Project/Application/helpers/vienna_addresses.py. Match one postal
// address only. Retain the house-number range but ignore private unit suffixes.
function matchAddress(address: unknown, postcode: string, title: unknown): Location | null {
  if (typeof address !== 'string' || !address || address.length > 250) return null;
  const text = normalise(address);
  if (text.match(/\b\d{4}\b/g)?.some(code => code !== postcode)) return null;
  const line = text.replace(/\b\d{4}\b(?:\s+wien\b)?/g, '').replace(/^[\s,]+|[\s,]+$/g, '');
  const match = line.match(/^([^,;/]+?)\s+(\d+[a-z]?(?:\s*-\s*\d+[a-z]?)?)(?:\/[\da-z/-]+)?$/);
  const street = streetKey(match?.[1] ?? line);
  if (!street) return null;
  const houses = index()[postcode + street];
  if (!houses) return null;
  const number = headlineNumber(title, postcode, street, match?.[2].replace(/\s/g, '') ?? '');
  const entrance = number ? houses[number] : undefined;
  const [lat, lon] = entrance ?? houses[''];
  if (!entrance) return { coordinates: { lat, lon }, coordinate_source: 'street' };
  const displayStreet = address.replace(/\b\d{4}\b(?:\s+wien\b)?/gi, '').replace(/^[\s,]+|[\s,]+$/g, '').replace(/\s+\d.*$/, '');
  return { coordinates: { lat, lon }, coordinate_source: 'exact',
    entrance_label: displayStreet + ' ' + number.toUpperCase() + ', ' + postcode + ' Wien' };
}

export function listingLocation(ad: Ad): Location {
  const zip = typeof ad.bezirk === 'string' ? ad.bezirk : '';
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
      return { coordinates: { lat, lon }, coordinate_source: source };
    }
  }
  return match ?? { coordinates: district, coordinate_source: 'district' };
}
