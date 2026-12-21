import { expect, test } from '@jest/globals';
import { searchLocations } from './location-search';

test.each([
  ['13 Karlsplatz, Vienna 1040, Austria', 'Karlsplatz 13, 1040 Wien'],
  ['1 1.Haidequerstraße, Vienna 1110, Austria', '1.Haidequerstraße 1, 1110 Wien'],
  ['Karlsplatz13, A-1040 Wien, Wieden, Österreich', 'Karlsplatz 13, 1040 Wien'],
  ['1140 Vienna, Postgasse 4/7, Austria', 'Postgasse 4, 1140 Wien'],
  ['Taborstr.20 / Stg. 2 / Tür 16', 'Taborstraße 20, 1020 Wien'],
  ['7. Mariahilfer Str. 20/3/8', 'Mariahilfer Straße 20, 1070 Wien'],
  ['Landstr. Hauptstr. 1, 1030 Wien, Landstraße', 'Landstraßer Hauptstraße 1, 1030 Wien'],
  ['Schottengasse 6–8/38, 1010', 'Schottengasse 6-8, 1010 Wien'],
  ['1010 Wien, Albertinaplatz S', 'Albertinaplatz S, 1010 Wien'],
  ['Burgring vor 3', 'Burgring vor 3, 1010 Wien'],
  ['Stifterbrücke 1431', 'Stifterbrücke 1431, 1140 Wien'],
  ['Hammerschmiedgraben 516/8', 'Hammerschmiedgraben 516/8, 1190 Wien'],
  ['Campus-Vienna-Biocenter 2', 'Campus-Vienna-Biocenter 2, 1030 Wien'],
  ['Hintere Zollamtsstraße 1, 1031 Wien', 'Hintere Zollamtsstraße 1, 1031 Wien'],
])('resolves %s to the registered address before stripping unit details', (input, label) => {
  const result = searchLocations(input);
  expect(result.message).toBeUndefined();
  expect(result.matches).toMatchObject([{ label, precision: 'entrance' }]);
});

test('preserves verified coordinates and offers a choice for repeated house numbers', () => {
  expect(searchLocations('Linzer Strasse 42').matches).toMatchObject([{ code: '1140', lat: 48.19343, lon: 16.311162 }]);
  expect(searchLocations('Postgasse 4').matches.map(pin => pin.code)).toEqual(['1010', '1140']);
  expect(searchLocations('Postgasse 4, 1130 Wien').message).toContain('postcode');
  expect(searchLocations('Postgasse 4, 1140 Wien, 1. Bezirk').matches).toEqual([]);
  expect(searchLocations('Postgasse 4, 1010, 1140 Wien').matches).toEqual([]);
  expect(searchLocations('x'.repeat(201)).matches).toEqual([]);
});

test('estimates have distinct precision and missing numbers require confirmation', () => {
  expect(searchLocations('Postgasse, 1010 Wien').matches).toMatchObject([{ precision: 'street' }]);
  expect(searchLocations('KLG Frohsinn').matches).toMatchObject([{ code: '1100', precision: 'street' }]);
  expect(searchLocations('Döbling')).toEqual(searchLocations('1190 Wien'));
  expect(searchLocations('1190 Wien, Doebling')).toEqual(searchLocations('1190 Wien'));
  expect(searchLocations('1099 Wien').matches).toEqual([]);
  expect(searchLocations('19. Bezirk').matches).toMatchObject([{ code: '1190', precision: 'district' }]);
  for (const address of ['Linzer Straße 9999, 1140 Wien', 'Unknown road 1, 1040 Wien']) {
    const { message, matches } = searchLocations(address);
    expect(matches.every(m => m.precision !== 'entrance')).toBe(true);
    expect(message || !matches.length).toBeTruthy();
  }
  const range = searchLocations('Schottengasse 6');
  expect(range.message).toBeTruthy();
  expect(range.matches[0].label).toBe('Schottengasse 6-8, 1010 Wien');
  const typo = searchLocations('Stephansplaz 3');
  expect(typo.message).toBeTruthy();
  expect(typo.matches).toMatchObject([{ label: 'Stephansplatz 3, 1010 Wien' }]);
});

test('filters spelling variants by district and preserves explicit postcodes', () => {
  expect(searchLocations('Brunnerstrasse 1, 1210 Wien').matches).toMatchObject([{ label: 'Brünner Straße 1, 1210 Wien' }]);
  expect(searchLocations('Brunnerstrasse 1').matches.map(m => m.code)).toEqual(['1210', '1230']);
  expect(searchLocations('Hintere Zollamtsstraße 1, 1031 Wien, Landstraße').matches)
    .toMatchObject([{ code: '1031', precision: 'entrance' }]);
  expect(searchLocations('1031 Wien').matches).toMatchObject([{ label: '1031 Wien', code: '1031' }]);
  expect(searchLocations('Brunner Straße 120').message).toContain('spelling');
  expect(searchLocations('Passage Triester Straße 1040 Wien').message).toContain('postcode');
  expect(searchLocations('Passage Triester Straße 1040 Wien, Favoriten').message).toContain('postcode');
  expect(searchLocations('Schottengasse 6--8, 1010 Wien')).toEqual(searchLocations('Schottengasse 6–8, 1010 Wien'));
});
