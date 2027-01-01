import { rankCuts, recentCut } from './price-cuts';

const now = Date.UTC(2026, 11, 21, 12), day = 86_400_000;
const at = (days: number) => new Date(now - days * day).toISOString();
const ad = { _id: 'a', bezirk: '1180', source_enum: 'willhaben', rooms: 2, area_m2: 52, price_total: 299000,
  first_scraped_at: at(60), processed_at: now / 1000, price_history: [{ price_total: 315000, recorded_at: at(1) }] };

test('dates and measures a recorded cut', () => {
  expect(recentCut(ad, now)).toEqual({ before: 315000, price: 299000, pct: expect.closeTo(5.08, 2), at: now - day });
});

test.each([
  ['old', { price_history: [{ price_total: 315000, recorded_at: at(15) }] }],
  ['undated', { price_history: [{ price_total: 315000 }] }],
  ['a rise', { price_total: 330000 }],
  ['cosmetic', { price_total: 314000 }],
  ['a likely correction', { price_total: 200000 }],
  ['only a switch to the price before VAT', { price_total: 499000, area_m2: 102, price_history: [{ price_total: 599400, recorded_at: at(1) }] }],
  ['raised first', { price_history: [{ price_total: 299000, recorded_at: at(30) }, { price_total: 315000, recorded_at: at(1) }] }],
  ['mostly undoing a rise', { price_history: [{ price_total: 300000, recorded_at: at(30) }, { price_total: 330000, recorded_at: at(1) }] }],
  ['from price on request', { price_history: [{ price_total: null, price_on_request: true, recorded_at: at(1) }] }],
  ['the opening ask of a replacement ad', { url: 'new', relist_events: [{ prior_url: 'old', republished_at: at(1) }] }],
])('leaves out a change that is %s', (_, change) => {
  expect(recentCut({ ...ad, ...change }, now)).toBeNull();
});

test('a cut after a repost, or on the same returned ad, still counts', () => {
  for (const event of [{ prior_url: 'old', republished_at: at(9) }, { prior_url: 'new', republished_at: at(1) }]) {
    expect(recentCut({ ...ad, url: 'new', relist_events: [event] }, now)).not.toBeNull();
  }
});

const linked = (change: object) => ({ ...ad, _id: 'linked', property_id: 'p', price_history: [], ...change });
const genuine = { ...ad, property_id: 'p' };

test('equal cuts use the same representative regardless of database order', () => {
  const copy = { ...genuine, _id: 'b' };
  expect(rankCuts([copy, genuine], now)).toEqual(rankCuts([genuine, copy], now));
});

test('a genuine reduction across linked offers counts once', () => {
  const second = linked({ source_enum: 'immo_kurier', price_history: [{ price_total: 315000, recorded_at: at(3) }] });
  const lagging = linked({ _id: 'lagging', price_total: 315000 });
  const withdrawn = { ...second, _id: 'withdrawn', listing_status: 'taken' };
  expect(rankCuts([genuine, second], now, [genuine, second, lagging, withdrawn]))
    .toEqual([expect.objectContaining({ before: 315000, price: 299000 })]);
});

test.each([
  ['the other site asked the lower price before the period', { price_total: 299000 }, false],
  ['the other site was only a little cheaper before', { price_total: 311000 }, true],
  ['the other ad is new at the lower price', { price_total: 299000, first_scraped_at: at(2) }, true],
  ['the new ask is another ad’s net price', { price_total: 299000, title: 'Nettopreis für Anleger', first_scraped_at: at(1) }, false],
  ['a lagging site still states the higher owner price', { price_total: 315000, description: 'Kaufpreis Eigennutzer: € 315.000' }, true],
  ['a withdrawn ad quotes a project minimum', { listing_status: 'taken', price_total: 315000,
    description: 'Kaufpreis Eigennutzer: € 315.000. Weitere Wohnungen im Projekt ab € 299.000 netto.' }, true],
  ['a let ad also quotes the investor price', { availability_status: 'rented', price_total: 315000,
    description: 'Anlegerpreis: € 299.000 | Eigennutzerpreis: € 315.000' }, true],
  ['a leased-land ad quotes a matching net price', { leasehold: true, title: 'Nettopreis für Anleger' }, true],
  ['an owner price was last checked before the cut', { price_total: 315000, description: 'Kaufpreis Eigennutzer: € 315.000', processed_at: (now - 1.2 * day) / 1000 }, true],
  ['an older check states both the owner and the new investor price', { price_total: 315000, description: 'Top 12 299.000 € netto. Kaufpreis Eigennutzer: € 315.000', processed_at: (now - 5 * day) / 1000 }, false],
  ['a linked price adds USt', { price_total: 315000, description: 'Kaufpreis € 299.000 + 20 % USt. | Eigennutzerpreis: € 315.000' }, false],
  ['a linked price adds MwSt', { price_total: 315000, description: 'Kaufpreis € 299.000 zzgl. 20 % MwSt. | Eigennutzerpreis: € 315.000' }, false],
  ['the cheaper ad is for a let home', { price_total: 280000, availability_status: 'rented_unbefristet' }, true],
  ['a separate net price was always lower', { price_total: 262500, title: 'Nettopreis für Anleger' }, true],
])('checks linked ads when %s', (_, change, kept) => {
  expect(rankCuts([genuine], now, [genuine, linked(change)])).toHaveLength(kept ? 1 : 0);
});

test('a new duplicate matching a price already seen this week is not a reduction', () => {
  const cheaper = linked({ first_scraped_at: at(10) });
  expect(rankCuts([{ ...genuine, first_scraped_at: at(3) }], now, [cheaper])).toEqual([]);
  // Replacing the URL keeps the withdrawn listing's original discovery date.
  const repost = { ...genuine, url: 'new', relist_events: [{ prior_url: 'old', republished_at: at(3) }] };
  expect(rankCuts([repost], now, [cheaper])).toEqual([]);
});

test('a linked ad without its own reduction is not a price cut', () => {
  const copy = linked({ price_total: 270000, first_scraped_at: at(1) });
  const owner = { ...ad, property_id: 'p', price_total: 315000, price_history: [] };
  expect(rankCuts([owner, copy], now, [owner, copy])).toEqual([]);
});

test('counts a home once and puts the largest cut first', () => {
  const rows = [
    ad, { ...ad, _id: 'other site', source_enum: 'immo_kurier', area_m2: 52.3 },
    { ...ad, _id: 'b', property_id: 'p', price_total: 250000, price_history: [{ price_total: 280000, recorded_at: at(2) }] },
    { ...ad, _id: 'matched ad', property_id: 'p', price_total: 255000, price_history: [{ price_total: 280000, recorded_at: at(2) }] },
    { ...ad, _id: 'unknown district', bezirk: '2340' },
  ];
  expect(rankCuts(rows, now).map(cut => cut.id)).toEqual(['b', 'a']);
});
