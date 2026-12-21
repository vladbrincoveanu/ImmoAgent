// Server-only search. Listing pins use the stricter, independent listing-location rules.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { districts } from './district-names';
import { getDistrictCentroid } from './district-centroids';
import { readAddressIndex } from './vienna-index';
import type { Coordinates } from './types';

type Houses = Record<string, [number, number]>;
type Street = { code: string; name: string; houses: Houses };
export type SearchHit = Coordinates & { code: string; label: string; precision: 'entrance' | 'street' | 'district' };
type Result = { matches: SearchHit[]; message?: string };

const compact = (s: string) => s.toLowerCase().replace(/ß/g, 'ss').replace(/[\s.'´’,-]/g, '');
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');
const spellings = (key: string) => new Set([key, plain(key),
  plain(key.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue'))]);
const districtKeys = new Map<string, number>();
districts.forEach((name, i) => {
  for (const key of spellings(compact(name))) districtKeys.set(key, i + 1);
});

function catalogue() {
  const { streets } = readAddressIndex() as { streets: Record<string, Houses> };
  const compressed = readFileSync(join(process.cwd(), 'data/vienna-search.json.gz'));
  const { names, extra } = JSON.parse(gunzipSync(compressed).toString()) as {
    names: Record<string, string>; extra: Record<string, Houses>;
  };
  const byName = new Map<string, Street[]>();
  const all: Street[] = [];
  for (const [id, name] of Object.entries(names)) {
    const houses = Object.assign(streets[id] ?? {}, extra[id]);
    const street = { code: id.slice(0, 4), name, houses };
    all.push(street);
    // Brunner Straße and Brünner Straße are both real streets. Keep both
    // until the supplied postcode and house number can disambiguate them.
    for (const alias of spellings(compact(name))) {
      byName.set(alias, [...byName.get(alias) ?? [], street]);
    }
  }
  return { byName, all };
}

let cached: ReturnType<typeof catalogue> | undefined;
function streetsFor(name: string) {
  const { byName } = cached ??= catalogue();
  const key = compact(name);
  const spelling = byName.has(key) ? key : key.replace(/^landstrhauptstr$/, 'landstrasserhauptstrasse')
    .replace(/str$/, 'strasse').replace(/g$/, 'gasse');
  const streets = byName.get(spelling);
  return streets && { streets, spelling };
}

const trim = (s: string) => s.replace(/^[ ,]+|[ ,]+$/g, '');

// Only remove localities at the edges. Vienna also occurs in street names,
// and a four-digit token inside a name or an entrance number is significant.
function locality(input: string) {
  let line = trim(input.normalize().replace(/[‐‑‒–—−]|--/g, '-').replace(/\s+/g, ' '));
  const cityAfterNumber = /\d{4}[ ,]+(?:Wien|Vienna)(?:[ ,]|$)/i.test(line);
  let postcode = '';
  let district = '';
  for (;;) {
    // Separate the house number before joining the words in a numeric
    // street name. "1 1.Haidequerstraße" is not "11.Haidequerstraße".
    const first = line.match(/^(\d{1,3}[a-z]?(?:-\d+[a-z]?)?(?:\/\d+)*)[, ]+(.+)$/i);
    if (first && streetsFor(first[2])) {
      line = first[2] + ' ' + first[1];
      break;
    }
    if (streetsFor(line)) break;
    const old = line;
    line = trim(line.replace(/^(?:Wien|Vienna|Austria|Österreich|Oesterreich)[ ,]+|[ ,]+(?:Wien|Vienna|Austria|Österreich|Oesterreich|AT)$/gi, ''));
    if (line !== old) continue;
    const zip = line.match(/^(?:AT?[- ]?)?(\d{4})(?:[ ,]+|$)|[ ,]+(?:AT?[- ]?)?(\d{4})$/i);
    if (zip) {
      const prefix = line.slice(0, zip.index);
      // 1431 is a house number at Stifterbrücke. 1040 at Passage Triester
      // Straße can also be a postcode, so never assume a door for "1040 Wien".
      if (zip[2] && zip[0][0] === ' ' && streetsFor(prefix)?.streets.some(s => s.houses[zip[2]])) {
        if (!postcode && cityAfterNumber && getDistrictCentroid(zip[2])) {
          return { line, code: district, confirmNumber: true };
        }
        break;
      }
      if (postcode && postcode !== (zip[1] || zip[2])) return;
      postcode = zip[1] || zip[2];
      line = trim(zip.index ? prefix : line.slice(zip[0].length));
      continue;
    }
    const ordinal = line.match(/^(\d{1,2})(?:\.? *Bezirk|\.)(?:[ ,]+|$)|(?:^|[ ,]+)(\d{1,2})\.? *Bezirk$|(?:^|[ ,]+)Wien (\d{1,2})\.$/i);
    let number: number;
    if (ordinal && !(ordinal[1] && splitStreet(line))) {
      number = Number(ordinal[1] || ordinal[2] || ordinal[3]);
      line = trim(ordinal.index ? line.slice(0, ordinal.index) : line.slice(ordinal[0].length));
    } else if (!postcode && /^\d{1,2}$/.test(line)) {
      number = Number(line);
      line = '';
    } else {
      const parts = line.split(',').map(trim);
      const part = [parts[0], parts[parts.length - 1]].find(s => districtKeys.has(compact(s)));
      if (!part) break;
      number = districtKeys.get(compact(part))!;
      line = trim(part === parts[0] ? line.slice(part.length) : line.slice(0, -part.length));
    }
    const prefix = String(100 + number);
    if (!districts[number - 1] || (district && district !== prefix)) return;
    district = prefix;
  }
  // The third district includes both 1030 and 1031.
  if (postcode && !postcode.startsWith(district)) return;
  return { line, code: postcode || district };
}

function numberKey(text: string) {
  return trim(text).toLowerCase().replace(/^(?:hausnr|nr|hausnummer|#)\.? */i, '')
    .replace(/^(?:ggü\.?|gegenueber) /, 'gegenüber ')
    .replace(/ *\| */g, ' ').replace(/ *([/-]) */g, '$1').replace(/(\d) ([a-z])(?=-|$)/g, '$1$2')
    .replace(/^(\d+)([a-z])-([a-z])$/, '$1$2-$1$3');
}

function splitStreet(line: string) {
  // Longest registered name first, including numeric names such as 12.-Februar-Platz.
  for (let i = line.length; i > 0; i--) {
    if (i < line.length && !/[ ,]/.test(line[i - 1]) && !/\d/.test(line[i])) continue;
    const found = streetsFor(trim(line.slice(0, i)));
    if (found) return { ...found, number: numberKey(line.slice(i)) };
  }
}

function hit({ code, name, houses }: Street, number: string): SearchHit {
  const [lat, lon] = houses[number];
  const suffix = number.replace(/(^|[\d-])([a-z])(?=-|$)/g, (_, before, letter) => before + letter.toUpperCase());
  return { code, lat, lon, label: name + (number ? ' ' + suffix : '') + ', ' + code + ' Wien',
    precision: number ? 'entrance' : 'street' };
}

// Try the registered identifier before stripping stairs, floor and door
// suffixes. A slash can be part of the actual number (e.g. 516/8).
const unit = /(?:[ ,/]+(?:(?:stiege|stg|top|tür|tuer|wohnung|whg|apt|apartment|haus|door)\.? *\d+[a-z]?|\d+\.? *(?:stock|og)|[ed]g)|\/(?:\d+[a-z]?(?:[.-]\d+[a-z]?)?|k\d+|rdb|[ed]g|og)|-(?:eg|dg|og)(?:-wohnheim)?)$/i;
function entrances(streets: Street[], number: string): SearchHit[] {
  while (number) {
    const found = streets.filter(s => Object.hasOwn(s.houses, number));
    if (found.length) return found.map(s => hit(s, number));
    const shorter = trim(number.replace(unit, ''));
    if (shorter === number) break;
    number = shorter;
  }
  return [];
}

function alternatives(streets: Street[], number: string) {
  // Never infer an entrance from a number inside a combined address.
  const base = number.split('/')[0];
  const n = Number(base);
  const choices: SearchHit[] = [];
  for (const street of streets) {
    for (const key of Object.keys(street.houses)) {
      const range = key.match(/^(\d+)-(\d+)$/);
      const contains = range && n >= +range[1] && n <= +range[2] && (n - +range[1]) % 2 === 0;
      const related = /^\d+[a-z]?(?:-\d+[a-z]?)?$/.test(base) && (base.split('-').includes(key)
        || key.replace(/[a-z]$/, '') === base.replace(/[a-z]$/, ''));
      if (contains || related) choices.push(hit(street, key));
    }
  }
  return [...choices.slice(0, 8), ...streets.map(s => hit(s, ''))];
}

// Corrections always need a click, even when only one street looks similar.
function similar(a: string, b: string) {
  if (b.startsWith(a)) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function suggestions(line: string, code: string): SearchHit[] {
  const name = line.split(/\d/, 1)[0];
  const query = plain(compact(name)).replace(/str$/, 'strasse');
  if (query.length < 4) return [];
  const number = numberKey(line.slice(name.length));
  const candidates = (cached ??= catalogue()).all.filter(s =>
    s.code.startsWith(code) && similar(query, plain(compact(s.name))));
  const exact = entrances(candidates, number);
  return (exact.length ? exact : candidates.map(s => hit(s, ''))).slice(0, 8);
}

export function searchLocations(input: string): Result {
  if (typeof input !== 'string' || input.length > 200) return { matches: [] };
  const parsed = locality(input);
  if (!parsed) return { matches: [] };
  const { line, code } = parsed;
  const districtCode = code.length === 3 ? code + '0' : code;
  const centre = getDistrictCentroid(districtCode === '1031' ? '1030' : districtCode);
  const district: SearchHit[] = centre ? [{ ...centre, code: districtCode, label: districtCode + ' Wien', precision: 'district' }] : [];
  if (!line) return { matches: district };
  const parts = splitStreet(line);
  if (!parts) {
    const candidates = suggestions(line, code);
    return candidates.length ? { matches: candidates, message: 'No exact match. Did you mean one of these?' }
      : { matches: district, message: 'No registered entrance found. You can rate the district instead.' };
  }
  const { streets, number, spelling } = parts;
  const local = streets.filter(s => s.code.startsWith(code));
  const matches = number ? entrances(local, number) : local.map(s => hit(s, ''));
  if (matches.length) {
    if (parsed.confirmNumber) return { matches, message: 'Is this the house number? Check the postcode before selecting.' };
    const written = local.filter(s => compact(s.name) === spelling);
    if (number && written.length && !entrances(written, number).length) {
      return { matches: [...matches, ...alternatives(written, number)],
        message: 'Only a similarly named street has this number. Check the spelling and postcode.' };
    }
    return { matches };
  }
  const elsewhere = streets.filter(s => !s.code.startsWith(code));
  const otherMatches = number ? entrances(elsewhere, number) : elsewhere.map(s => hit(s, ''));
  return { matches: [...otherMatches, ...alternatives(local, number)], message: otherMatches.length
    ? 'No registered entrance in that postcode. Check the alternatives below.'
    : 'No registered entrance with that number. Choose an alternative or rate the street.' };
}
