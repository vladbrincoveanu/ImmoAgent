import { expect, it } from '@jest/globals';
import { ObjectId, type Document } from 'mongodb';
import { buyerAd, distinctHomes, earliestSeen, mergeCopies, pastSightings } from './purchase-homes';
import { moveInStatus, tenureFacts } from './purchase-tenure';
import { groupBuildings, publicScore } from './ranked-purchases';
import { purchaseScorer } from './purchase-ranking';

const flat = { _id: 'main', address: 'Beispielstraße 24', bezirk: '1100', area_m2: 60, rooms: 2,
  title: 'Wohnung Top 57', source: 'first', price_total: 254200, processed_at: 1700000000 };

it.each(['Endnutzerpreis: € 274.800,-', '€ 274.800,00 für den Eigennutzer', 'Kaufpreis Eigennutzer EUR 274 800',
  'Eigennutzerpreis: € 274.800 zzgl. Provision 3 %'])(
  'uses the stated price in %s with compulsory parking and keeps the original ask', owner => {
    const row = buyerAd({ ...flat, parking_treatment: 'required_extra', parking_eur: 12000,
      purchase_description: 'Anlegerpreis netto: € 254.200\n' + owner + '\nProvision: 3% zzgl. USt.' });
    expect(row).toMatchObject({ price_total: 274800, package_eur: 286800, headline_price: 254200,
      investor_only: false, price_per_m2: 4580 });
  });

it.each(['Eigennutzerpreis: € 274.800 – € 350.000', 'Eigennutzerpreis: 274.800-350.000 EUR',
  'Eigennutzer: EUR 274.800,00 – EUR 350.000,00', '€ 274.800 – € 350.000 für Eigennutzer',
  'Eigennutzerpreis: € 274.800,– – € 350.000,–', 'Für Anleger und Eigennutzer: € 274.800 – € 350.000',
  'Eigennutzerpreis: € 274.800 – € 350.000 (Garage optional)', 'Eigennutzerpreis: € 274.800 brutto – € 350.000',
  'Eigennutzerpreis: € 274.800,–-€ 350.000,–', 'Eigennutzerpreis: € 274.800 –\n€ 350.000',
  'Anlegerpreis: € 254.200 – € 320.000, Eigennutzerpreis auf Anfrage',
  '€ 350.000 – € 274.800 für Eigennutzer', 'Eigennutzerpreis: € 350.000 – € 274.800',
  'Anlegerpreis: € 254.200 – € 300.000 Eigennutzerpreis inkl. USt: € 274.800 – € 350.000'])(
  'does not use an end of the project range in %s as the price of one flat', purchase_description => {
    expect(buyerAd({ ...flat, title: 'Vorsorgewohnung', purchase_description })).toMatchObject({ owner_price: null,
      price_total: null, package_eur: null, headline_price: 254200, investor_only: true, price_excluded: true });
  });

it.each(['Eigennutzerpreis: € 274.800,–', 'Eigennutzerpreis: € 274.800,-', '€ 274.800,– für Eigennutzer',
  'Eigennutzerpreis: € 274.800,– – Stellplatz: € 25.000,–', 'Eigennutzerpreis: € 274.800 – € 25.000 KFZ-Stellplatz',
  'Eigennutzerpreis: € 274.800,-- € 25.000 Tiefgaragenplatz',
  'Anlegerpreis: € 254.200 – Eigennutzerpreis: € 274.800', 'Anlegerpreis: € 254.200 – € 274.800 für Eigennutzer – Stellplatz € 25.000',
  'Kaufpreis netto: € 254.200 – € 274.800 für Eigennutzer zzgl. € 25.000 Garage',
  'Kaufpreis (exkl. USt): € 254.200 – € 274.800 für Eigennutzer', 'Anlegerpreis: € 254.200 – € 274.800 als Eigennutzer',
  'Kaufpreis: € 254.200 netto – € 274.800 für Eigennutzer', 'Eigennutzerpreis: € 274.800 – € 286.800 inkl. Stellplatz',
  'Eigennutzerpreis: € 274.800,–\n€ 286.800 inkl. Stellplatz',
  'Eigennutzerpreis: € 274.800 – € 254.200 für Anleger'])(
  'keeps the single owner price in %s', purchase_description => {
    expect(buyerAd({ ...flat, title: 'Vorsorgewohnung', purchase_description })).toMatchObject({
      price_total: 274800, package_eur: 274800, headline_price: 254200, investor_only: false });
  });

it('separates prices from an adjacent commission clause and units in different staircases', () => {
  const ad = { ...flat, purchase_description: 'Anlegerpreis: € 254.200,– | Eigennutzerpreis: € 274.800,– | Provision: 3 %' };
  const rows = mergeCopies([buyerAd({ ...ad, property_id: 'a', title: 'Stiege 1, Top 4' }),
    buyerAd({ ...ad, property_id: 'a', title: 'Stiege 2, Top 4', availability_status: 'rented' })]);
  expect(groupBuildings(distinctHomes(rows))).toMatchObject([{ unit_count: 2, lowest_owner_price: 274800 }]);
  expect(rows[0].possession).toBe('unknown');
});

it('does not use VAT on the commission or invent an owner price by grossing up', () => {
  expect(buyerAd({ ...flat, purchase_description: 'Käuferprovision 3 % zzgl. USt.' })).toMatchObject({
    price_total: 254200, investor_only: false });
  for (const title of ['Nettopreis', 'Anlegerwohnung', 'Vorsorgewohnung', 'Investment', '€ 300.000 zzgl. USt.']) {
    expect(buyerAd({ ...flat, title })).toMatchObject({ price_total: null, investor_only: true, price_excluded: true });
  }
  expect(buyerAd({ ...flat, title: 'Zwangsversteigerung' })).toMatchObject({ price_total: null, is_auction: true });
});

it.each([true, false])('keeps a shared door if one staircase is missing (named first %s)', first => {
  const pair = [buyerAd({ ...flat, property_id: 'p', title: 'Stiege 1, Top 7', availability_status: 'vacant' }),
    buyerAd({ ...flat, property_id: 'p', title: 'Top 7', source: 'other', availability_status: 'rented' })];
  const rows = mergeCopies(first ? pair : pair.reverse());
  expect(distinctHomes(rows)).toHaveLength(1);
  expect(rows.every(row => row.possession.endsWith('tenancy'))).toBe(true);
});

it.each([
  ['', 'Move-in status not stated'],
  ['Kein Baurecht. Nicht vermietet.', 'Move-in status not stated'],
  ['Bestandsfrei', 'Advertised vacant'],
  ['Derzeit vermietet bis 31.12.2028', 'Let until 31.12.2028'],
  ['Unbefristet vermietet', 'Let without an end date'],
  ['Vermietete Wohnung', 'Let · end date not stated'],
  ['Baurechtswohnung', 'Leased land · Move-in status not stated'],
  ['Kein Hauptwohnsitz erlaubt', 'No full-time residence · Move-in status not stated'],
  ['Voraussichtliche Fertigstellung: Q4 2028', 'Planned handover · Q4 2028'],
])('describes the move-in evidence from "%s"', (purchase_description, expected) => {
  expect(moveInStatus(tenureFacts({ purchase_description }))).toBe(expected);
});

it('links a numbered unit at two prices and inherits missing facts and the oldest date without reviving a fee waiver', () => {
  const rows = mergeCopies([
    buyerAd({ ...flat, maklerprovision_pct: 3, purchase_description: 'Endnutzer: € 274.800' }),
    buyerAd({ ...flat, source: 'other', title: 'Anleger Top 57', price_history: [{ date: '2022-10-15' }],
      lift_present: true, is_provisionsfrei: true, purchase_description: 'Unbefristet vermietet' }),
    buyerAd({ ...flat, title: 'Top 58', price_total: 260000 }),
  ]);
  const units = distinctHomes(rows);
  expect(units).toHaveLength(2);
  expect(units[0]).toMatchObject({ first_scraped_at: Date.parse('2022-10-15') / 1000, lift_present: true,
    commission_free: false, price_excluded: true, possession: 'open_ended_tenancy' });
  expect(groupBuildings(units)).toMatchObject([{ unit_count: 2, lowest_owner_price: 260000 }]);
});

it.each([
  ['yes against no', [true, false], null],
  ['a third copy without a claim', [true, false, undefined], null],
  ['agreement on yes', [true, true], true],
  ['agreement on no', [false, false], false],
  ['yes and missing', [true, undefined], true],
  ['no and missing', [false, null], false],
  ['only missing', [undefined, null], null],
])('reconciles the lift across copies in any order: %s', (_, claims, expected) => {
  const ads = claims.map((lift_present, i) => ({ ...flat, _id: String(i), source: 's' + i, processed_at: 1700000000 + i, lift_present }));
  for (let turn = 0; turn < ads.length; turn++) {
    ads.push(ads.shift()!);
    for (const order of [ads, [...ads].reverse()]) {
      const neighbour = { ...flat, _id: 'n', title: 'Top 58', lift_present: true };
      const rows = mergeCopies([...order, neighbour].map(buyerAd));
      expect(rows.filter(row => row._id !== 'n').map(row => row.lift_present)).toEqual(claims.map(() => expected));
      expect(rows.find(row => row._id === 'n')!.lift_present).toBe(true);
    }
  }
  expect(ads.map(ad => ad.lift_present).sort()).toEqual([...claims].sort());
});

it('reconciles the lift when one publisher or a relisted price contradicts itself', () => {
  const ad = { ...flat, title: 'Helle Wohnung', floor: '2', area_m2: 60.5 };
  const same = [{ ...ad, _id: 'a', lift_present: true }, { ...ad, _id: 'b', lift_present: false }];
  const relisted = [{ ...ad, _id: 'a', area_m2: 60, lift_present: true },
    { ...ad, _id: 'b', area_m2: 60, source: 'other', price_total: 260000, lift_present: false }];
  for (const [pair, shown] of [[same, 1], [relisted, 2]] as const) for (const order of [pair, [...pair].reverse()]) {
    expect(mergeCopies(order.map(buyerAd)).map(row => row.lift_present)).toEqual(Array(shown).fill(null));
  }
});

it.each([true, false])('keeps a tenancy and leased land from a linked copy when the newest ad is blank (blank first %s)', first => {
  const blank = buyerAd({ ...flat, property_id: 'p', processed_at: 1700000100 });
  const told = [buyerAd({ ...flat, property_id: 'p', source: 'other', purchase_description: 'Vermietet bis 30.06.2028.' }),
    buyerAd({ ...flat, property_id: 'p', source: 'third', purchase_description: 'Baurechtsgrund. Vermietete Wohnung. Kein Hauptwohnsitz möglich.' })];
  const rows = mergeCopies(first ? [blank, ...told] : [...told, blank]);
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row).toMatchObject({ possession: 'fixed_term_tenancy', advertised_lease_end: '30.06.2028',
      leasehold_disclosed: true, restricted_use: true, price_excluded: true });
    expect(purchaseScorer([])(row).value.points).toBeNull();
  }
});

it('scores raw report rows with the same facts as the dashboard', () => {
  const market = Array.from({ length: 20 }, (_, i) => ({ ...flat, _id: i, property_id: 'm' + i, address: 'Testplatz ' + i }));
  const points = (purchase_description: string) => purchaseScorer(market)({ ...flat, purchase_description }).value.points;
  expect(points('Bestandsfrei. Der Stellplatz ist vermietet.')).toBe(15);
  for (const text of ['Monatliche Nettomiete: € 61,99', 'Baurechtsgeber ist die Stadt', 'Der Mietvertrag läuft bis 30.06.2028',
    'Hauptwohnsitzmeldung nicht möglich', 'Fertigstellung Dezember 2098']) expect(points(text)).toBeNull();
});

it('keeps ineligible homes and renovation projects out of ordinary comparisons and avoids a score with no evidence', () => {
  const market = Array.from({ length: 20 }, (_, i) => buyerAd({ ...flat, _id: i, address: 'Testplatz ' + i,
    title: 'Wohnung Top ' + i, price_total: 300000 + i }));
  const score = purchaseScorer(market);
  for (const title of ['Baurecht', 'vermietet bis 2029', 'Anlegerwohnung', 'Sanierungsbedürftig', 'Kein Hauptwohnsitz']) {
    const result = score(buyerAd({ ...flat, title }));
    expect(result.value.points).toBeNull();
    expect(publicScore(result)).toBeNull();
  }
});

it('distinguishes audience descriptions and VAT on contract costs from the price of an investment unit', () => {
  const project = 'Singles, Paare, Senioren sowie Anleger. Erstvermietung Ihrer Anlegerwohnung kostenlos! Beziehbar ab: Q4 2028';
  expect(buyerAd({ ...flat, purchase_description: project })).toMatchObject({
    price_total: flat.price_total, investor_only: false, completion: 'Q4 2028' });
  expect(buyerAd({ ...flat, purchase_description: project + ' | Anlegerpreis netto 254200 EUR' }).investor_only).toBe(true);
  for (const purchase_description of ['Ideal für Singles, Paare oder Anleger.', 'Auch für Anleger interessant.',
    'Ideal für Anleger und Singles.', 'Ideal für Anleger, Singles oder Studenten.',
    'Für Anleger, Eigennutzer oder kreative Köpfe.', 'Vertragserrichtung 1,5 % des Kaufpreises zzgl. 20 % USt.']) {
    expect(buyerAd({ ...flat, purchase_description }).investor_only).toBe(false);
  }
  expect(buyerAd({ ...flat, title: 'Wohninvestment Nähe Reumannplatz' }).investor_only).toBe(true);
  expect(buyerAd({ ...flat, purchase_description: 'Anlegerpreis 254200 EUR, Eigennutzerpreis 274800 EUR' }).price_total).toBe(274800);
});

it('reads an investor headline that also lists a garage, without hiding homes over a parking price', () => {
  const title = 'DANUBE FIELDS – INVESTMENT AUF EIGENGRUND - WÄRMEPUMPE – GARAGE – U1!';
  expect(buyerAd({ ...flat, title })).toMatchObject({ price_total: null, investor_only: true });
  for (const ad of [{ title: 'Wohnung mit Garage + Kaufpreis netto 399.000 €' },
    { purchase_description: 'Notar frei wählbar, Nettopreis € 254.200 zzgl. 20 % USt.' },
    { purchase_description: 'Notar: Mag. Muster, Kaufpreis € 254.200 zzgl. 20 % USt.' }]) {
    expect(buyerAd({ ...flat, ...ad }).investor_only).toBe(true);
  }
  expect(buyerAd({ ...flat, title, purchase_description: 'Kaufpreis für Eigennutzer: € 274.800.-' }))
    .toMatchObject({ price_total: 274800, investor_only: false });
  for (const ad of [{ title: title.replace('INVESTMENT', 'WOHNEN') }, { title: 'Ideal für Anleger und Singles, mit Garage' },
    { title: 'Wohnung, Stellplatz € 25.000 zzgl. USt.' }, { title: 'Wohnung mit Balkon – Stellplatz für Anleger: € 25.000' },
    { purchase_description: 'Vertragserrichtung: 1,5 % des Kaufpreises netto zzgl. 20 % USt.' },
    { title: 'Wohnung am Park, Garage: Kaufpreis netto 25.000 €' },
    { purchase_description: 'Vertragserrichtung: 1,5 % vom Kaufpreis netto zzgl. 20 % USt.' },
    { purchase_description: 'Notarhonorar: € 2.000 netto zzgl. 20 % USt.' },
    { purchase_description: 'Vertragserrichtungshonorar: 1,5% netto des Kaufpreises zzgl. 20% USt. und Barauslagen' }, { purchase_description: 'Stellplatz für Anleger: € 25.000' }]) {
    expect(buyerAd({ ...flat, ...ad })).toMatchObject({ price_total: flat.price_total, investor_only: false });
  }
});

it.each([
  'Honorar: 1,8 % vom Kaufpreis zzgl. 20 % USt., Barauslagen und Beglaubigung', 'Treuhandentgelt in Höhe von 1,5% vom Gesamt-Kaufpreis (zzgl. USt und Barauslagen)',
  'Maklerhonorar: 3% des Brutto. Kaufpreises + 20% MwSt', '3,0% Maklerhonorar + 20% USt.', 'Kosten: 2.000 EUR + Barauslagen + 20 % USt, ansonsten 1,5% plus Barauslagen plus 20% USt',
  'Minimum fee: EUR2,000 + disbursements + 20% VAT, otherwise 1.5% of the purchase price + disbursements + 20% VAT', 'Abwicklung der Finanzierung: pauschal EUR 800, netto zzgl. USt.',
  'Vertragskosten, mind. EUR 2.500,00 (zzgl. 20% USt)', 'Gebühr: 0,25% vom Finanzierungsbetrag\n(zzgl. 20% USt)', 'Beglaubigung: EUR 260,- zzgl. 20% USt',
  '2 Bruttomonatsmieten bei Wohnungen zzgl. 20% MwSt', 'Provision Euro: 3.00 % exkl. MwSt'])('does not take VAT on a fee for VAT on the price of the home: %s', purchase_description => {
  expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ price_total: flat.price_total, investor_only: false });
});

it.each(['Kaufpreis: EUR 254.200,00\n(zzgl. 20% USt)', 'Kaufpreis EUR 254 200 zzgl. 20% USt', 'Der Kaufpreis beträgt 1.254.200 EUR zzgl. USt', 'Der angeführte Kaufpreis versteht sich zuzüglich 20 % Umsatzsteuer',
  'Kaufpreis: € 5.400 zzgl. USt pro m²', 'Kaufpreis: € 55.000 zzgl. 20 % USt.', 'Der Kaufpreis für Eigennutzer liegt bei € 254.200 zzgl. 20 % USt.', '€ 254.200 für Eigennutzer zzgl. 20 % USt.'])('still reads a price without VAT as an investor price: %s', purchase_description => {
  expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ price_total: null, investor_only: true });
});

it.each([
  'Es entstehen 33 hochwertige Eigentums- und Vorsorgewohnungen.', 'Ideal als modernes Eigenheim oder als Vorsorgewohnung', 'Eine gute Wahl und ein sicheres Investment.',
  'Die Wohnungen eignen sich ebenso hervorragend als wertbeständige Vorsorgewohnungen für Singles.', 'Perfekt als Investment oder zur Eigennutzung', 'Für Eigennutzer:innen und Anleger:innen',
  'Ein Zuhause für Paare, Familien oder auch Anleger', 'Auch Anleger sind hier bestens aufgehoben', 'Hinweis: Die Wohnung kann alternativ auch als Anlegerwohnung erworben werden',
  'Anlegerpreis auf Anfrage', 'Gerne übermitteln wir Ihnen auf Anfrage auch die Preisliste für Anleger', 'Option für Anleger: Diese Wohnung kann als Vorsorgewohnung erworben werden',
  'Ideal für: • Familien mit Platzbedarf • Lifestyle-orientierte Eigennutzer • sowie Anleger, die Wert auf Stabilität legen', 'Suchagent anlegen - https://beispiel-investment.at/registrieren'])('shows a home that owners and investors may buy: %s', purchase_description => {
  expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ price_total: flat.price_total, investor_only: false });
});

it('does not take let flats elsewhere in the building for an offer to investors', () => {
  for (const purchase_description of [
    'Das Angebot umfasst leerstehende, sanierungsbedürftige Wohnungen sowie unbefristet vermietete Anlagewohnungen. Die Einheit ist leerstehend.',
    'Darüber hinaus werden 10 unsanierte Einheiten sowie 5 unbefristet vermietete Objekte angeboten, die sich besonders für Anleger eignen.',
    'Für Familien entstehen ganz persönliche Räume. Für Anleger wiederum eröffnet die Vielzahl an Wohnungstypen ein breites Portfolio.',
  ]) expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ investor_only: false, price_total: flat.price_total });
  expect(buyerAd({ ...flat, purchase_description: 'Unbefristet vermietete Anlagewohnung' }).investor_only).toBe(true);
});

it.each(['Diese 2-Zimmer-Vorsorgewohnung bietet Platz für Paare', 'Nicht zum Selbstbezug, sondern für Anleger mit Weitblick', 'Ausschließlich für Anleger, auch ohne Erfahrung', 'Das Projekt ist wie gemacht für Anleger',
  'Ihr neues Investment für Anleger (Eigennutzung ist derzeit nicht möglich)', 'Auch für Familien. Der Anlegerpreis beträgt € 254.200', 'Auch für Familien. Anlegerpreis netto',
  '* Platz für Familien * Nur für Anleger geeignet', '* Platz für Familien * Diese Vorsorgewohnung wird zur Vermietung erworben'])('still hides an offer for investors: %s', purchase_description => {
  expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ price_total: null, investor_only: true });
});

it('reads a headline that invites owners and investors', () => {
  const investor = (title: string) => buyerAd({ ...flat, title, description: title.toLowerCase() }).investor_only;
  for (const title of ['Loggiawohnung – ideal für Singles, Paare oder als Investment', 'Wohnen auf Eigengrund ++ ANLEGER und EIGENNUTZER']) expect(investor(title)).toBe(false);
  for (const title of ['Ihr sicheres Investment', 'Anlegerwohnung für Singles', 'Vorsorgewohnung, auch für Familien', 'Anlegerpreis auf Anfrage – Wohnung mit Balkon']) expect(investor(title)).toBe(true);
});

it.each([
  'Der Kaufpreis beträgt für Anleger EUR 254.200 Netto zzgl. 20% USt.', 'Anlegerpreis: EUR 254.200,-- zzgl. USt', 'Anlegerpreis zzgl 20 % = 254.200EUR',
  'Der Anlegerpreis für diese Wohnung liegt bei € 254.200,- zuz. 20% USt.', 'Der Kaufpreis beträgt: EUR 274.800.- Der Kaufpreis für Anleger beträgt: EUR 254.200.- zzgl. 20 % USt.',
  'Für Anleger ist auch ein Netto-Verkauf um € 254.200,- zuz. 20% USt. möglich', 'Die Wohnung ist auch zum Anlegerpreis erhältlich und kostet 254.200 EUR zzgl. 20 % USt.',
  'Bei dem angegebenen Kaufpreis handelt es sich um den Eigennutzerpreis . Anlegerpreis auf Anfrage. Attraktiv für Anleger.'])(
  'uses the advertised price if the investor price is a lower one: %s', purchase_description => {
    expect(buyerAd({ ...flat, price_total: 274800, purchase_description })).toMatchObject({ price_total: 274800, investor_only: false, price_excluded: false });
  });

it.each([
  ['Anlegerpreis', { title: 'Wohnen am Park - Anlegerpreis' }], ['the investor price itself', { price_total: 254200 }], ['a far higher price', { price_total: 400000 }],
  ['the investor price itself, with cents', { price_total: 254200.5, purchase_description: 'Anlegerpreis: € 254.200,50 netto' }],
  ['a price only for investors', { purchase_description: 'Nur für Anleger! Anlegerpreis: € 254.200 netto' }], ['a price that the ad calls net', { purchase_description: 'Der angegebene Kaufpreis versteht sich netto zzgl. 20% USt. Anlegerpreis ab € 254.200' }],
  ['the end of an investor range', { purchase_description: 'Anlegerpreis: € 254.200 bis € 274.800 netto' }],
  ['the end of a range with a tax note', { purchase_description: 'Anlegerpreis: € 254.200 netto bis € 274.800 netto' }], ['a net price that does not match', { purchase_description: 'Kaufpreis (exkl. MWSt): 254200 Eur' }],
  ['a project list', { purchase_description: 'Anlegerpreis: € 254.200\nAnlegerpreis: € 261.000' }], ['a parking price', { purchase_description: 'Nettopreis. Stellplatz für Anleger: € 26.000 zzgl. USt' }],
])('does not take %s for the price of an owner', (_, ad) => {
  expect(buyerAd({ ...flat, price_total: 274800, purchase_description: 'Anlegerpreis: € 254.200 zzgl. USt', ...ad })).toMatchObject({ price_total: null, investor_only: true });
});

it('uses an advertised price that is the stated net price with VAT', () => {
  expect(buyerAd({ ...flat, price_total: 305040, purchase_description: 'Kaufpreis (exkl. MWSt): 254200 Eur' })).toMatchObject({ price_total: 305040, investor_only: false });
});

it.each(['Der Kaufpreis beläuft sich für Endnutzer auf Euro 274.800,-- und für Anleger auf Euro 254.200,-- zzgl. 20% USt.', 'Der Kaufpreis für Eigennutzer liegt bei € 274.800,-.', 'Kaufpreis (Eigennutzer): € 274.800,-- Kaufpreis (Anleger): € 254.200,92 zzgl. 20% USt.',
  'Die Wohnung kann auch als Eigennutzer für274.800,-- erworben werden. Ein Garagenstellplatz kostet 26.500,-- bzw. 30.000,-- als Eigennutzer.',
  'Kaufpreis Eigennutzer (WHG): € 274.800,00\nKaufpreis TG-Stellplatz Eigennutzer: € 30.000,00', 'Der Preis zur Eigennutzung beträgt EUR 274.800,-\nStellplatz\nEigennutzer 35.000,-'])(
  'reads the owner price of the home next to other prices: %s', purchase_description => {
    expect(buyerAd({ ...flat, title: 'Vorsorgewohnung', purchase_description })).toMatchObject({ price_total: 274800, investor_only: false });
  });

it.each([
  ['Betriebskosten: 283,41 Euro inkl. Rücklage und Steuer', 283.41], ['Die Betriebskosten inkl. Rücklage und Steuer beträgt 342,48 Euro im Monat.', 342.48],
  ['Monatliche Vorschreibung Euro 175,53 (BK, Verwaltungskosten und Rücklage)', 175.53], ['Die monatlichen Gesamtkosten inkl. BK+Rücklage+Lift+USt. betragen € 405,02.', 405.02],
  ['Die monatliche Vorschreibung der Hausverwaltung beträgt aktuell EUR 590,98 inkl. Betriebskosten, Rücklage und USt für die Wohnung', 590.98],
  ['Die monatliche Vorschreibung für Hausbetriebskosten und Reparaturrücklage beläuft sich derzeit auf € 647,51.', 647.51],
  ['Monatliche Betriebskosten: ca. € 227,- (bereits inklusive Heizung, Warmwasser und Reparaturrücklage)', 227], ['Die monatlichen Betriebskosten inkl. Wasser und Reparaturrücklage betragen EUR 201,94.', 201.94],
  ['Monatliche Betriebskosten: € 227,07 inkl. USt. (Betriebskosten, Verwaltung und Rücklage, ab 01.12.2026)', 227.07], ['Die laufenden Betriebskosten liegen bei ca. 250,- EUR inklusive Rücklagen.', 250],
  ['Monatliche Vorschreibung laut Oktober 2026: 292,33 € inklusive Umsatzsteuer, einschließlich Instandhaltungsfonds', 292.33],
  ['Monatliche Gesamtkosten inklusive Heizung und Reparaturrücklage laut vorliegenden Unterlagen: EUR 292,28', 292.28],
  ['Die monatliche Vorschreibung beträgt EUR 590,98 inkl. Betriebskosten, Rücklage und USt für die Wohnung und EUR 75,77 inkl. Betriebskosten, Rücklage und USt für den Parkplatz.', 666.75],
  ['Die Betriebskosten in der Höhe von € 251,74 setzen sich zusammen aus: Reparaturfonds € 66,92; Betriebskosten € 168,02, Umsatzsteuer € 16,80.', 251.74],
])('reads the whole monthly bill, with the reserve, from: %s', (purchase_description, bill) => {
  expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ monthly_charges_eur: bill });
});

it.each([['Betriebskosten: 283,41 Euro zzgl. Rücklage', 283.41], ['Betriebskosten: 154,20 Euro\nRücklage: 40 Euro', 154.2], ['Betriebskosten: € 245,00 inkl. Heizung und Warmwasser. Die Rücklage beträgt € 80', 245],
  ['Die monatliche Vorschreibung für Hausbetriebskosten und Lift beläuft sich auf € 250. Die Rücklage beträgt € 60.', 224.25], ['Die Betriebskosten von € 250 setzen sich zusammen aus Wasser und Müll. Die Rücklage beträgt € 60.', 250],
  ['Betriebskosten: € 224,25 exkl. USt.', 246.68]])('keeps running costs without the reserve apart from the whole bill: %s', (purchase_description, betriebskosten) => {
  const ad = buyerAd({ ...flat, betriebskosten: 224.25, betriebskosten_estimated: true, purchase_description });
  expect([ad.monthly_charges_eur, ad.betriebskosten]).toEqual([undefined, betriebskosten]);
});

it('treats the price of a sale by online offers as a guide price without a bargain comparison', () => {
  for (const purchase_description of [
    'Der Verkauf wird über das *) digitale Angebotsverfahren / DAVE abgewickelt.',
    'Beim angegebenen Preis handelt es sich um einen Richtpreis, da der Preis vom Interessenten mit einem Anbot definiert wird.',
    'Der DAVE-Richtpreis beträgt € 269.000,--.']) {
    expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ price_total: flat.price_total, guide_price: true, price_excluded: true });
  }
  for (const purchase_description of ['Verkauf zum Fixpreis, kein Angebotsverfahren.', 'Fixpreis, kein digitales\nAngebotsverfahren.', 'Kreditrate laut Richtpreis der Bank.', 'Wir freuen uns auf Ihr Angebot.']) {
    expect(buyerAd({ ...flat, purchase_description })).toMatchObject({ guide_price: false, price_excluded: false });
  }
  const [offers, copy] = [{ purchase_description: 'Digitales Angebotsverfahren' }, { source_enum: 'wohnnet' }]
    .map((ad, i) => buyerAd({ ...flat, property_id: 'same', ...ad, _id: String(i) }));
  expect(mergeCopies([offers, copy]).map(row => [row.guide_price, row.price_excluded])).toEqual([[true, true], [true, true]]);
});

it('keeps VAT on monthly costs and contract expenses separate from VAT on the asking price', () => {
  const costs = 'Vertragserrichtung: 1,5% + Barauslagen + 20 % USt.\nMonatliche Kosten (exkl. MWSt): 376,43 EUR\nSonstige Kosten (exkl. MWSt): 145,57 EUR';
  const ad = { ...flat, price_total: 319000, purchase_description: costs };
  expect(buyerAd(ad)).toMatchObject({ price_total: 319000, investor_only: false });
  expect(buyerAd({ ...ad, purchase_description: 'Kaufpreis 319.000 EUR zzgl. 20 % USt, ' + costs }))
    .toMatchObject({ price_total: null, investor_only: true });
});

it('fills explicit floor, lift, heating and a bill including reserve from the ad', () => {
  const ad = buyerAd({ ...flat, heating: '29,2', betriebskosten_estimated: true,
    purchase_description: 'In der 2. Etage (mit Lift) mit Gastherme. Betriebskosten: € 307,23 inklusive Rücklage und Ust.' });
  expect(ad).toMatchObject({ floor: 2, lift_present: true, heating: 'Gastherme', monthly_charges_eur: 307.23 });
  expect(buyerAd({ ...flat, purchase_description: 'Im 1. Stock. Ein Lift ist im Haus nicht vorhanden. Monatliche Betriebskosten EUR 66,24 inkl. USt.' }))
    .toMatchObject({ lift_present: false, floor: 1, betriebskosten: 66.24, betriebskosten_estimated: false });
  expect(buyerAd({ ...flat, purchase_description: 'Im 3. Liftstock. Monatliche Vorschreibung € 589,53.' }))
    .toMatchObject({ floor: 3, lift_present: true, monthly_charges_eur: 589.53 });
  expect(buyerAd({ ...flat, purchase_description: 'Die Wohnung liegt im Erdgeschoß.' })).toMatchObject({ floor: 0 });
});

it.each([
  ['Betriebskosten: EUR 159,92 monatlich (inkl. Rücklage EUR 53,01, Stand Jänner 2026)', { monthly_charges_eur: 159.92 }],
  ['Monatliche Betriebskosten inkl. Rücklage: ca. € 215,85', { monthly_charges_eur: 215.85 }],
  ['Die monatliche Vorschreibung für Betriebskosten und Rücklage beträgt derzeit ca. € 290,–.', { monthly_charges_eur: 290 }],
  ['Betriebskosten, Steuer und RR ca. € 220,00', { monthly_charges_eur: 220 }],
  ['Betriebskosten inklusive USt.: 183,84 € Instandhaltungsrücklage: 92,85 €', { betriebskosten: 183.84, monthly_charges_eur: undefined }],
  ['Betriebskosten netto: 143,53 €\n10 % Umsatzsteuer auf die Betriebskosten: 14,35 €\nGesamt: 273,51 € monatlich inklusive Rücklage und Umsatzsteuer.',
    { betriebskosten: undefined, monthly_charges_eur: 273.51 }],
  ['EUR 9,89 Reparaturrücklage EUR 264,60 Betriebskosten EUR 25,47 Betriebskosten Lift EUR 29,01 USt.', { betriebskosten: undefined, monthly_charges_eur: undefined }],
  ['Rücklage: EUR 59,00\nBetriebskosten: EUR 200,00\nUSt.: EUR 20,00', { betriebskosten: 200, monthly_charges_eur: undefined }],
  ['Monatliche Kosten: 183,84 €\nGesamt: 273,51 € monatlich inklusive Rücklage', { monthly_charges_eur: 273.51 }],
  ['Kaufpreis: € 200.000 Betriebskosten € 120,50 Heizkosten € 60', { betriebskosten: 120.5, monthly_charges_eur: undefined }],
  ['Betriebskosten: ca. € 2,50/m² (exkl. Reparaturrücklage)', { betriebskosten: undefined, monthly_charges_eur: undefined }],
  ['Betriebskosten: € 200 pro Monat (inkl. Rücklage)', { monthly_charges_eur: 200 }],
  ['Betriebskosten: 200 € und Rücklage: 50 €', { betriebskosten: 200, monthly_charges_eur: undefined }],
  ['Betriebskosten: € 180 monatlich (exkl. Rücklage)', { betriebskosten: 180, monthly_charges_eur: undefined }],
  ['Betriebskosten und Rücklage: € 3,90/m²', { betriebskosten: undefined, monthly_charges_eur: undefined }],
  ['Betriebskosten betragen monatlich ca. EUR 1.151 (inkl. Rücklage und USt.).', { monthly_charges_eur: 1151 }],
  ['Die aktuellen Betriebskosten betragen EUR 581,59 (inklusive Rücklage und Umsatzsteuer).', { monthly_charges_eur: 581.59 }],
  ['Betriebskosten belaufen sich auf € 159,22 inklusive Reparaturrücklage.', { monthly_charges_eur: 159.22 }],
  ['Betriebskosten belaufen sich gegenwärtig auf € 118,01 und inkludieren auch bereits anteilig den Beitrag für die Reparaturrücklage', { monthly_charges_eur: 118.01 }],
  ['Betriebskosten inkl. Rücklage sowie Akonto KW/WW und Heizung/Kühlung: EUR 393,-- / Monat', { monthly_charges_eur: 393 }],
  ['Betriebskosten inklusive Instandhaltungsfonds: € 133,58 monatlich', { monthly_charges_eur: 133.58 }],
  ['Die monatlichen Kosten belaufen sich laut den vorliegenden Angaben derzeit auf ca. EUR 185,68 inklusive Umsatzsteuer.', { monthly_charges_eur: 185.68 }],
  ['monatliche Kosten ab 01/2026: € 215,65 Stand Reparaturrücklage 2026: 6.103,31 €', { monthly_charges_eur: 215.65 }],
  ['Heizkosten-Akonto: € 104,14 netto Gesamtvorschreibung brutto: € 401,00 / Monat', { monthly_charges_eur: 401 }],
  ['Betriebskosten netto: € 177,50 zzgl. 10 % USt.: € 17,75 Rücklage: € 21,30 Gesamt: € 216,55', { betriebskosten: 195.25, monthly_charges_eur: 216.55 }],
  ['Betriebskosten: € 186,97 zzgl. Ust, Rücklagenbetrag: € 112,39, in Summe dzt. pro Monat: € 318,06', { monthly_charges_eur: 318.06 }],
  ['Betriebskosten: Vorschreibung 2026 - 225,20 EUR / Monat', { betriebskosten: 225.2, monthly_charges_eur: undefined }],
  ['Betriebskosten dzt. : 179,85 € zzgl. 10% Ust.', { betriebskosten: 197.84, monthly_charges_eur: undefined }],
  ['Betriebskosten belaufen sich auf ca. EUR 190,- zzgl. Rücklage von ca. EUR 70,-', { betriebskosten: 190, monthly_charges_eur: undefined }],
  ['Die monatlichen Kosten betragen EUR 215,00 zzgl. Rücklage von EUR 70,00.', { betriebskosten: 215, monthly_charges_eur: undefined }],
  ['Monatliche Kosten: € 85 für Heizung und Warmwasser. Betriebskosten: EUR 220.', { betriebskosten: 220, monthly_charges_eur: undefined }],
  ['Gesamt: EUR 264,00 bestehend aus: Betriebskosten: EUR 150,00 Rücklage: EUR 60,00 Darlehen: EUR 54,00', { monthly_charges_eur: 264 }],
  ['Betriebskosten 2026 EUR 180,00', { betriebskosten: 180, monthly_charges_eur: undefined }],
  ['Betriebskosten für die Top 40 belaufen sich auf ca 95EUR.', { betriebskosten: undefined, monthly_charges_eur: undefined }],
  ['Die monatlichen Betriebskosten inklusive Reparaturrücklage betragen gesamt nur € 94,20.', { monthly_charges_eur: 94.2 }],
  ['Betriebskosten: 132,53 + 10% UST= € 145,78 + Rep. Rücklage € 63,87 Gesamtbruttobetriebskosten € 209,65', { monthly_charges_eur: 209.65 }],
  ['Die monatlichen Kosten (Stand April 2026) belaufen sich aktuell auf rund € 239,94 brutto.', { monthly_charges_eur: 239.94 }],
  ['Monatliche Kosten:\nWE-Rücklage: 198,28 €\nBetriebskosten dzt.: netto 163,60 € + 10% USt 16,36 € = brutto 179,96 €', { betriebskosten: 179.96, monthly_charges_eur: undefined }],
  ['BK derzeit netto € 138,23 Heizung netto €113,00 Rücklage €39,- Gesamt brutto/Monat €326,66 inkl. Rücklage', { monthly_charges_eur: 326.66 }],
  ['Betriebskosten: EUR 19,93 Reparaturrücklage EUR 88,28 Betriebskosten EUR 34,97 Betriebskosten Heizung EUR 6,99 20% USt. EUR 170,74 gesamt Nebenkosten:', { monthly_charges_eur: 170.74 }],
  ['Gesamtbruttobetriebskosten € 209,65 Für nähere Informationen kontaktieren Sie uns', { monthly_charges_eur: 209.65 }],
  ['Die Höhe der monatlichen Betriebskosten für die Wohnung inklusive Rücklage und Aufzugskosten beträgt insgesamt brutto 201,76 EUR.', { monthly_charges_eur: 201.76 }],
  ['Die Betriebskosten inkl. Steuern und Reparaturrücklage betragen ca. 347,00 EUR monatlich.', { monthly_charges_eur: 347 }],
  ['Kaufpreis: EUR 269.000,00 BK + Reparatur Rücklage: EUR 102,97', { monthly_charges_eur: 102.97 }],
  ['BK + USt. + Reparatur Rücklage: 151,84 Euro', { monthly_charges_eur: 151.84 }],
  ['Betriebskosten EUR 138,40 Lift-Betriebskosten EUR 1,58 Reparatur-Rücklage EUR 133,03 Monatsvorschreibung: EUR 273,01', { monthly_charges_eur: 273.01 }],
  ['Betriebskosten € 109,53 zzg. 10% MwSt Reparaturrücklage € 54,18 Vorschreibung gesamt inkl. MwSt: € 174,66 / Monat', { monthly_charges_eur: 174.66 }],
  ['Die Betriebskosten inklusive Warmwasser und Heizung belaufen sich derzeit auf rund 305,50 Euro monatlich!', { betriebskosten: 305.5, monthly_charges_eur: undefined }],
  ['Betriebskosten (inkl. Heizung, Warmwasser, Garage & USt.):\nEUR 362,- / Monat', { betriebskosten: 362, monthly_charges_eur: undefined }],
  ['Hausbetriebskosten inkl. Lift und USt. EUR140,21\nInstandhaltungsrücklage inkl. Lift EUR72,57\nReparaturrücklage Stand per Ende Dezember 2025 ca. EUR8.000', { betriebskosten: 140.21, ruecklage_eur_month: 72.57 }],
  ['Betriebskosten betragen derzeit € 273,14 plus Rücklagen € 112,31. Der Rücklagenstand beträgt per 11/26 € 293.885,-', { betriebskosten: 273.14, ruecklage_eur_month: 112.31 }],
  ['Betriebskosten inkl. USt.: 181,36 Euro Rücklage: 87,97 Euro Heizungs-Akonto inkl. USt.: 74,38 Euro', { betriebskosten: 181.36, ruecklage_eur_month: 87.97 }],
  ['* RÜCKLAGE WOHNUNG: 50,80 € * BETRIEBSKOSTEN GARAGE: 25,35 € * RÜCKLAGE GARAGE: 5,08 €', { ruecklage_eur_month: 50.8 }],
  ['Betriebskosten: € 170,00. Davon Rücklage: € 40,00', { monthly_charges_eur: 170, ruecklage_eur_month: undefined }],
  ['Betriebskosten: € 170,00 inkl. USt. Davon Rücklage: € 40,00', { monthly_charges_eur: 170, ruecklage_eur_month: undefined }],
  ['Monatliche Kosten: € 385 FÜR DIE WOHNUNG (inkl. Heizung, Warmwasser und Rücklage)', { monthly_charges_eur: 385 }],
  ['Monatliche Kosten: € 385 für die Wohnung (exkl. Rücklage). Rücklage: € 40,00', { betriebskosten: 385, monthly_charges_eur: undefined, ruecklage_eur_month: 40 }],
  ['Monatliche Kosten: € 85 FÜR HEIZUNG', { monthly_charges_eur: undefined }],
  ['WE-Rücklage: € 15,00 p.M. derzeit', { ruecklage_eur_month: 15 }],
  ['Betriebskosten: 141,57 Betriebskosten 68,16 Reparaturrücklage 14,16 USt. (10 %) --------------- 223,89 Gesamt Kaufpreis: EUR 429.000,--', { monthly_charges_eur: 223.89 }],
  ['• Rücklage EUR 117,74 • Betriebskosten EUR 148,72 GESAMT Vorschreibung EUR 281,33 sowie Gas', { monthly_charges_eur: 281.33 }],
  ['Gesamtvorschreibung Wohnung: EUR 143,71 Gesamtvorschreibung Garage: EUR 50,88', { monthly_charges_eur: 143.71 }],
  ['Die monatliche Vorschreibung für die Wohnung beträgt laut Vorschreibung für das Jahr 2026 derzeit insgesamt € 343,57. Darin sind Betriebskosten enthalten.', { monthly_charges_eur: 343.57 }],
  ['Energieklasse B und den monatlichen Gesamtvorschreibungen von € 368,18 inklusive Heizung und Warmwasser', { monthly_charges_eur: 368.18 }],
  ['Monatliche Betriebskosten gesamt: EUR 548,75 , bestehend aus: Betriebskosten inkl. USt: EUR 258,40 Reparaturrücklage: EUR 156,61', { betriebskosten: 258.4, monthly_charges_eur: 548.75 }],
  ['Betriebskosten: EUR 193,52\nHeizkosten: EUR 183,26\nReparaturrücklage: EUR 72,70\nGesamt: EUR 524,81 brutto', { monthly_charges_eur: 524.81 }],
  ['* Betriebskosten: € 176\n* Instandhaltung: € 78\n* Summe: € 254 monatlich', { betriebskosten: 176, monthly_charges_eur: 254 }],
  ['Die monatlichen Betriebskosten inklusive Reparaturumlage betragen netto € 166,13.', { betriebskosten: undefined, monthly_charges_eur: undefined }],
  ['Rücklage: € 65.364\nGesamt: € 299 pro m²', { monthly_charges_eur: undefined }],
])('reads whether the stated bill already includes the reserve: %s', (purchase_description, facts) => {
  const ad = buyerAd({ ...flat, purchase_description });
  expect({ betriebskosten: ad.betriebskosten, monthly_charges_eur: ad.monthly_charges_eur, ruecklage_eur_month: ad.ruecklage_eur_month }).toMatchObject(facts);
});

it.each([
  ['Ein Lift ist derzeit nicht vorhanden. Sollte ein Dachausbau folgen, kommt einer.', false],
  ['Derzeit verfügt das Haus über keinen Lift, wobei sich der Verkäufer verpflichtet, bis 2028 einen zu errichten.', false],
  ['ALTBAU-TRAUM IN WÄHRING * LIFT KOMMT! * TOP LAGE', false],
  ['Im Rahmen des bereits genehmigten Dachausbaus ist auch die Errichtung des Personenaufzuges geplant.', false],
  ['Im Zuge dessen ist auch der Einbau eines Aufzugs geplant, wodurch der Wohnkomfort steigt.', false],
  ['Der Einbau eines Aufzugs ist genehmigt.', false],
  ['Die Errichtung des Personenaufzuges wird seitens der Verkäuferin binnen 24 Monaten zugesagt!', false],
  ['Die Wohnung liegt im 2. Stock (Lifteinbau bis 2028) eines Altbaus.', false],
  ['Ein Lift ist bereits in Planung und wird demnächst eingebaut.', false],
  ['Ein Lift wird zu einem späteren Zeitpunkt im Zuge eines Dachausbaus errichtet.', false],
  ['Ein Liftausbau ist bereits bewilligt und wird demnächst realisiert.', false],
  ['Im Zuge des Dachgeschossausbaus wird ein Aufzug eingebaut (voraussichtlich Anfang 2027).', false],
  ['Im Gebäude wird demnächst ein Lift eingebaut, welcher einen barrierefreien Zugang ermöglicht.', false],
  ['Ein Lift (für jeden nutzbar) wird aktuell eingebaut, ohne dass Ihnen Errichtungskosten entstehen!', false],
  ['Der Personenaufzug und die Balkonflächen werden bis spätestens Ende 2029 errichtet.', false],
  ['Zukünftiger Ausbau des Dachgeschosses inklusive Einbau eines Personenaufzugs.', false],
  ['Im Zuge der Sanierung wurde ein Lift eingebaut.', true],
  ['Der Lift wird derzeit modernisiert.', true],
  ['1. Liftstock - Balkon geplant, Bewilligung offen', true],
  ['Der Zugang ist über den bestehenden Lift möglich, der mit einem Schlüssel bedient wird.', true],
  ['Der Dachgeschossausbau umfasste den Einbau eines Personenaufzugs.', true],
  ['Erneuerung der Haustechnik, Einbau eines Liftes und Sanierung der Fassade.', true],
  ['Im 3. Stock mit Lift. Im Hoftrakt ist der Einbau eines Aufzugs geplant.', true],
  ['Lift, Fahrradraum. Ein Dachausbau ist geplant.', true],
])('shows no lift while the ad only plans one: %s', (purchase_description, lift_present) => {
  // Portals tick the box as soon as an ad mentions a lift.
  expect(buyerAd({ ...flat, lift_present: true, purchase_description }).lift_present).toBe(lift_present);
});

it('keeps the planned lift of a building that is not finished yet', () => {
  expect(buyerAd({ ...flat, lift_present: true, purchase_description: 'Fertigstellung: Q3 2028. Ein Lift ist geplant.' }).lift_present).toBe(true);
});

it('adds the separate bill of a garage that the buyer must take', () => {
  const ad = { ...flat, purchase_description: 'Gesamtvorschreibung Wohnung: EUR 143,71 Monatsvorschreibung Garagenplatz: Rücklage EUR 29,93 Gesamtvorschreibung Garage: EUR 50,88' };
  expect(buyerAd(ad).monthly_charges_eur).toBe(143.71);
  expect(buyerAd({ ...ad, parking_treatment: 'required_extra', parking_eur: 11000 }).monthly_charges_eur).toBe(194.59);
});

it('makes no price claim for a home that is sold only with another one', () => {
  for (const ad of [{ title: 'Rückzugsort zum Penthouse – nur gemeinsam mit einer Großwohnung erhältlich' },
    { purchase_description: 'Verkauf ausschließlich gemeinsam mit einer der großen Penthousewohnungen.' }]) {
    expect(buyerAd({ ...flat, ...ad })).toMatchObject({ not_a_home: 'Sold only with another home',
      price_excluded: true, price_total: flat.price_total, package_eur: null, parking_treatment: 'unclear' });
  }
  const [tied, copy] = [{ purchase_description: 'Verkauf nur gemeinsam mit der Nachbarwohnung.' }, { source_enum: 'wohnnet', package_eur: flat.price_total, purchase_description: 'Es besteht eine Bürowidmung.' }]
    .map((ad, i) => buyerAd({ ...flat, property_id: 'same', ...ad, _id: String(i) }));
  expect(mergeCopies([tied, copy]).map(row => [row.package_eur, row.parking_treatment])).toEqual([[null, 'unclear'], [null, 'unclear']]);
  for (const purchase_description of ['Besichtigung nur gemeinsam mit einer Nachbarwohnung.', 'Der Keller wird gemeinsam mit der Wohnung verkauft.']) {
    expect(buyerAd({ ...flat, purchase_description }).not_a_home).toBeNull();
  }
});

it.each([
  ['Diese als Atelier gewidmete Liegenschaft im Dachgeschoss bietet eine helle Umgebung.', true],
  ['Derzeit ist dieses Loft als Büro genutzt und gewidmet. Die Umwidmung zur Wohnung läuft.', true],
  ['Die Aufenthaltsräume im Erdgeschoss sind als Arbeitsräume, nicht als Wohnräume gewidmet.', true],
  ['Durch die Bürowidmung bietet die Wohnung vielfältige Nutzungsmöglichkeiten.', true],
  ['Sämtliche Wohnungen sind für Wohnzwecke gewidmet.', false],
  ['Die ehemals als Büro gewidmete Fläche wurde bereits zu Wohnzwecken umgewidmet.', false],
  ['Im 1. und 2. Stock entstehen gewerblich gewidmete Apartments.', false],
  ['Das Dachgeschoss ist dem Rückzug gewidmet, ein Raum eignet sich als Büro.', false],
  ['Auch als Büro oder Ordination geeignet.', false],
  ['Es besteht keine Bürowidmung.', false],
  ['Die Wohnung ist nicht als Büro, sondern als Wohnung gewidmet.', false],
  ['Die Räume sind als Büro und als Wohnung gewidmet.', false],
  ['Die Räume sind als Wohnung oder als Büro gewidmet.', false],
  ['Die Räume sind nicht als Wohnung, sondern als Büro gewidmet.', true],
])('makes no price claim for rooms that are not approved for living: %s', (purchase_description, unapproved) => {
  const ad = buyerAd({ ...flat, purchase_description });
  expect([ad.not_a_home, ad.price_excluded]).toEqual([unapproved ? 'Not approved for living' : null, unapproved]);
});

it('makes no price claim for rooms that the ad calls unsuited to living', () => {
  const ad = (purchase_description: string) => buyerAd({ ...flat, purchase_description });
  expect(ad('Aufgrund der Souterrainlage und der Feuchtigkeit ist das Objekt aus unserer Sicht nicht als klassische Wohnung für eine dauerhafte Wohnnutzung zu positionieren.'))
    .toMatchObject({ not_a_home: 'Not suited to living', price_excluded: true });
  expect(ad('Die Fläche ist nicht als Wohnung geeignet.').not_a_home).toBe('Not suited to living');
  for (const text of ['Nicht nur als Wohnung, auch als Büro geeignet.', 'Der Keller ist nicht als Wohnung geeignet.'])
    expect(ad(text).not_a_home).toBeNull();
});

it.each([
  [{ title: 'Komplettsanierung erforderlich. Aber sehr gute Aufteilung.' }, true],
  [{ title: 'One-Room Period Apartment in Need of Renovation in a Prime Location' }, true],
  [{ title: 'Dein Sanierungsprojekt! 2-Zimmer-Altbau ohne Heizung' }, true],
  [{ title: 'HANDWERKER HIGHLIGHT | 33 m² große 1-Zimmerwohnung' }, true],
  [{ title: 'Diese Garçonnière ist Ihr Rohdiamant!' }, true],
  [{ purchase_description: 'Diese sanierungswürdige Eigentumswohnung liegt im 2. OG.' }, true],
  [{ purchase_description: 'Komplett Sanierung erforderlich.' }, true],
  [{ purchase_description: 'Die Wohnung weist einen erheblichen rückgestauten Sanierungs- und Renovierungsbedarf auf.' }, true],
  [{ purchase_description: 'Eine Einheit ist modernisiert, während die zweite Renovierungsbedarf aufweist.' }, true],
  [{ purchase_description: 'So wird aus einer in die Jahre gekommenen Altbauwohnung Ihr Zuhause.' }, true],
  [{ title: 'ADAPTIERUNGSBEDÜRFTIGE - ALTBAUWOHNUNG MIT CHARME' }, true],
  [{ purchase_description: 'Sie befindet sich in einem modernisierungsbedürftigen Zustand.' }, true],
  [{ purchase_description: 'Die Wohnung verfügt über keine Heizung.' }, true],
  [{ purchase_description: 'Ein Kostenvoranschlag für den Einbau einer Heizung liegt vor.' }, true],
  [{ purchase_description: 'Es ist eine Erneuerung der Sanitär- sowie der Elektro- und Heizungsinstallation erforderlich.' }, true],
  [{ purchase_description: 'Der Modernisierungsbedarf eröffnet die Möglichkeit, die Wohnung umfassend zu erneuern.' }, true],
  [{ purchase_description: 'Für alle, die bereit sind, durch gezielte Sanierungsmaßnahmen neues Leben in die Wohnung zu bringen.' }, true],
  [{ purchase_description: 'Die Wohnung bedarf einer Modernisierung, bietet aber viel Potenzial.' }, true],
  [{ purchase_description: 'Die Wohnung bedarf keiner Sanierung.' }, false],
  [{ purchase_description: 'Die Wohnung ist teilweise modernisierungsbedürftig.' }, false],
  [{ purchase_description: 'Die Wohnung weist einen überschaubaren Modernisierungsbedarf auf.' }, false],
  [{ purchase_description: 'Im Zuge der Sanierung erfolgte der Einbau einer Heizung.' }, false],
  [{ purchase_description: 'Im Keller gibt es keine Heizung.' }, false],
  [{ purchase_description: 'Sanierungsarbeiten sind nicht erforderlich.' }, false],
  [{ purchase_description: 'Es ist keine Sanierung erforderlich.' }, false],
  [{ purchase_description: 'Eine Sanierung ist nicht notwendig.' }, false],
  [{ purchase_description: 'Es besteht leichter Renovierungsbedarf.' }, false],
  [{ purchase_description: 'Andere Wohnungen weisen einen umfassenderen Sanierungsbedarf auf.' }, false],
  [{ purchase_description: 'Das Sanierungsprojekt wurde 2024 abgeschlossen.' }, false],
  [{ purchase_description: 'Two-Room Period Apartment in Need of Renovation: see our other ads.' }, false],
  [{ purchase_description: 'Die Küche ist etwas in die Jahre gekommen.' }, false],
  [{ title: 'Erstbezug nach Sanierung' }, false],
])('tells a home that needs renovation from a finished one: %j', (ad, needs_work) => {
  expect(buyerAd({ ...flat, ...ad }).needs_work).toBe(needs_work);
});

it.each([
  ['Voraussichtlich anteilig ca. 84.200 € Kosten. Dies kann in Darlehensraten (monatlich 942 €) oder mit Einmalerlag beglichen werden.', 942],
  ['Eine thermische Sanierung wurde bereits beschlossen. Dies verursacht 434,61 € an zusätzlichen monatlichen Kosten ca. 15,4 Jahre lang.', 434.61],
  ['Zu den monatlichen Kosten kommen 80EUR Darlehensrückzahlung dazu.', 80],
  ['Betriebskosten: EUR 129,01\nRücklagen: EUR 26,55\nDarlehen: EUR 85,92', 85.92],
  ['Betriebskosten brutto: € 153,82 Darlehen: € 52,38 Strom wird separat abgerechnet.', 52.38],
  ['Es ist ein Sanierungsdarlehen der Eigentümergemeinschaft zu übernehmen, welches mtl. € 92,- beträgt.', 92],
  ['Gesamtvorschreibung: € 320,00 pro Monat. Hinzu kommt eine Sanierungsdarlehensrate von monatlich € 85,00.', 85],
  ['Darlehensrate: € 90,00 monatlich. Das Darlehen wird beim Verkauf nicht getilgt.', 90],
  ['Gesamtvorschreibung: € 320. Zzgl. Sanierungsdarlehen: € 85 monatlich.', 85],
  ['Darlehensrate: € 90,00 monatlich. Das Darlehen wird nicht vom Verkäufer getilgt.', 90],
  ['Die Sanierung wurde zum Teil aus Eigenmitteln bezahlt. Gesamtvorschreibung: € 320. Hinzu kommt eine Sanierungsdarlehensrate von monatlich € 85.', 85],
  ['Darlehensrate: € 90,00 monatlich. Es ist 2035 vollständig getilgt.', 90],
  // The stated bill already contains these.
  ['Gesamt: EUR 557,98 bestehend aus: Betriebskosten: EUR 262,75 Rücklage: EUR 159,24 Sanierungsdarlehen: EUR 135,99', 0, 557.98],
  ['BK € 114,80 + Rücklagen € 111,12 + Darlehen € 92,15 + USt. € 11,48 = gesamt € 329,55.', 0],
  ['monatliche Kosten (inkl. MWSt): 194,66 Eur\nKosten "Sonstiges":- Darlehen Statik Keller: 28,30 EUR', 0, 194.66],
  ['Die Gesamtvorschreibung von € 320 setzt sich aus Betriebskosten, Rücklage und einem Sanierungsdarlehen von monatlich € 85 zusammen. Heizkosten zzgl. nach Verbrauch.', 0, 320],
  ['Betriebskosten 100,00 EUR, Rücklage 50,00 EUR, Darlehen 30,00 EUR', 0, 180],
  ['BK inkl. Sanierungsdarlehen: 212€', undefined],
  // The seller pays it off, or it is the buyer's own loan.
  ['Das Darlehen der Gemeinschaft: monatlich € 85,31. Der offene Betrag wird vom Verkäufer vollständig getilgt.', 0],
  ['Darlehensrate: € 90,00 monatlich. Der Verkäufer tilgt das Darlehen beim Verkauf.', 0],
  ['Sanierungsdarlehen: EUR 1200 jährlich', undefined],
  ['Jährliche Darlehensrate: EUR 960,00', undefined],
  ['Finanzierungsbeispiel\nEigenmittel: € 60.000\nDarlehensrate: € 950 monatlich', undefined],
  ['Finanzierungsvorschlag: Darlehen, monatlich EUR 556,--', undefined],
  ['Kreditrate monatlich € 900', undefined],
  ['Das Darlehen von € 85.000 läuft bis 2041.', undefined],
])('adds a building loan that comes on top of the bill: %s', (purchase_description, loan, bill: number | undefined = undefined) => {
  const ad = buyerAd({ ...flat, purchase_description, monthly_charges_eur: bill });
  expect(ad.building_loan_eur_month).toBe(loan);
  expect(ad.price_excluded).toBe(!!loan);
});

it('does not count a building loan twice across copies of one home', () => {
  const [included, separate, silent] = [
    { monthly_charges_eur: 557.98, purchase_description: 'Gesamt: EUR 557,98 bestehend aus: Betriebskosten: EUR 262,75 Sanierungsdarlehen: EUR 135,99' },
    { purchase_description: 'Betriebskosten: € 262,75 Darlehen: € 135,99' }, {},
  ].map((ad, i) => buyerAd({ ...flat, property_id: 'same', ...ad, source_enum: String(i), _id: String(i) }));
  const copies = (...ads: Document[]) => mergeCopies(structuredClone(ads)).map(row => [row.monthly_charges_eur, row.building_loan_eur_month]);
  expect(copies(included, separate)).toEqual([[557.98, 0], [557.98, 0]]);
  expect(copies(separate, silent)).toEqual([[undefined, 135.99], [undefined, 135.99]]);
  // A bill without a word about the loan: included if the other copy's parts fit into it, on top if they do not.
  const bill = (monthly_charges_eur: number) => ({ ...silent, monthly_charges_eur });
  expect(copies(bill(398.74), separate)[0]).toEqual([398.74, 0]);
  expect(copies(bill(264), separate)[0]).toEqual([264, 135.99]);
  expect(copies(bill(264), separate)[1]).toEqual([264, 135.99]);
});

it('does not present project floors, reserve balances, operating rates or numeric HWB as unit facts', () => {
  const ad = buyerAd({ ...flat, heating: '110,8', purchase_description:
    'Wohnungen im 3. und 4. Stock sowie im 5. Stock. Betriebskosten: € 12,20 pro m². Rücklage € 182.000.' });
  expect(ad.floor).toBeUndefined();
  expect(buyerAd({ ...flat, purchase_description: 'Rollläden ab dem 1. OG.' }).floor).toBeUndefined();
  expect(buyerAd({ ...flat, purchase_description: 'Stockwerk: EG + 1.OG' }).floor).toBe('EG + 1. OG');
  expect(buyerAd({ ...flat, purchase_description: 'Monatliche Vorschreibung inklusive Heizung, Warmwasser und Stellplatz: derzeit rund € 445,–' }).monthly_charges_eur).toBe(445);
  expect(ad.lift_present).toBeUndefined();
  expect(ad.betriebskosten).toBeUndefined();
  expect(ad.ruecklage_eur_month).toBeUndefined();
  expect(ad.heating).toBeNull();
});

it.each([
  ['Lift: ja, Balkon: nein', { lift_present: true }],
  ['Lift: ja Balkon: nein', { lift_present: true }],
  ['Lift vorhanden, Keller nicht vorhanden', { lift_present: true }],
  ['Das Haus verfügt über einen Aufzug.', { lift_present: true }],
  ['Das Haus verfügt über keinen Aufzug.', { lift_present: false }],
  ['Aufzug: nein', { lift_present: false }],
  ['Lift vorhanden: nein', { lift_present: false }],
  ['Lift verfügbar Balkon: nein', { lift_present: true }],
  ['Fernwärme und Fußbodenheizung sind geplant. Derzeit Gastherme.', { heating: 'Gastherme' }],
  ['Fernwärme und Lift geplant.', { heating: 'Fernwärme', lift_present: false }],
  ['Die Wohnung ist nicht mit dem Lift erreichbar.', { lift_present: undefined }],
  ['Keine Fußbodenheizung, geheizt wird mit Fernwärme.', { heating: 'Fernwärme' }],
  ['Ein Anschluss an die Fernwärme ist geplant. Derzeit Gastherme.', { heating: 'Gastherme' }],
  ['Maisonette im 2. und 3. Stock.', { floor: undefined }],
  ['Im 3. Stock, 2. Zimmer hofseitig.', { floor: 3 }],
])('reads "%s" without mixing up neighbouring facts', (purchase_description, facts) => {
  const { lift_present, heating, floor } = buyerAd({ ...flat, purchase_description });
  expect({ lift_present, heating, floor }).toEqual({ lift_present: undefined, heating: undefined, floor: undefined, ...facts });
});

it('dates a home by its first sighting or a past price, never by its last refresh alone', () => {
  const [processed_at, created, change] = [1790000000, 1780000000, 1760000000];
  const _id = ObjectId.createFromTime(created);
  expect(earliestSeen({ processed_at })).toBeNull();
  expect(earliestSeen({ _id, processed_at })).toBe(created);
  expect(earliestSeen({ _id, processed_at, first_scraped_at: 1785000000, price_history: [{ recorded_at: new Date(change * 1000) }] })).toBe(change);
  expect(earliestSeen({ first_scraped_at: Date.now() / 1000 + 86400, processed_at })).toBeNull();
});

it.each([
  ['the same numbered unit under another title and price', { price_total: 239000, title: 'Altbau', description: 'Top 57' }, {}, true],
  ['the same ad at another price', { title: 'Helle Wohnung', floor: 2, price_total: 239000 }, { title: 'Helle Wohnung', floor: 2 }, true],
  ['a sibling flat with only a round size', { title: 'Helle Wohnung', price_total: 239000 }, { title: 'Helle Wohnung' }, false],
  ['the same unit above a list of facts', { description: 'Top 4\nZimmer: 3', title: 'Altbau' }, { title: 'Wohnung Top 4', description: 'Zimmer: 3' }, true],
  ['another three-room flat in the building', { title: 'Top 3-Zimmer Wohnung', area_m2: 71 }, { title: 'TOP 3-Zimmer Neubau' }, false],
  ['another unit in the building', { title: 'Wohnung Top 58' }, {}, false],
  ['the same headline without a street', { title: 'Helle Wohnung', address: '1100 Wien', price_total: 239000 },
    { title: 'Helle Wohnung', address: '1100 Wien' }, false],
])('takes the date of a withdrawn ad for %s: %#', (_, past, now, matches) => {
  const [old, recent] = [1690000000, 1699000000];
  const first = pastSightings([{ ...flat, _id: 'old', first_scraped_at: old, ...past }]);
  const [row] = mergeCopies([buyerAd({ ...flat, first_scraped_at: recent, ...now })], first);
  expect(row).toMatchObject({ first_scraped_at: matches ? old : recent, price_total: flat.price_total });
});

const repost = { ...flat, title: 'Kompakte Wohnung in ruhiger Lage nahe der U-Bahn', area_m2: 60.75 };
const [withdrawnAt, repostedAt] = [1690000000, 1699000000];
const repostRows = (past: object[], now: object[]) => mergeCopies(
  now.map((ad, i) => buyerAd({ ...repost, _id: 'new' + i, first_scraped_at: repostedAt, ...ad })),
  pastSightings(past.map((ad, i) => ({ ...repost, _id: 'old' + i, price_total: 285000, first_scraped_at: withdrawnAt,
    lift_present: true, ...ad }))));

it.each([
  ['the repost adds the floor', {}, { floor: '2. Stock' }],
  ['the repost omits the floor', { floor: 2 }, {}],
  ['only the heating names a floor', { purchase_description: 'Gasetagenheizung' }, { floor: 2 }],
  ['only one address names the city', { address: 'Beispielstraße 24, 1100 Wien' }, { floor: '2. Stock' }],
])('keeps the first sighting but no withdrawn price or fact when %s', (_, past, now) => {
  const rows = repostRows([past], [now]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ _id: 'new0', first_scraped_at: withdrawnAt, price_total: 254200 });
  expect(rows[0].lift_present).toBeUndefined();
  expect(rows[0].floor).toBe((now as { floor?: string }).floor);
});

it.each<[string, object[], object[]]>([
  ['another floor', [{ floor: 3 }], [{ floor: 2 }]],
  ['another staircase', [{ description: 'Stiege 1' }], [{ floor: 2, description: 'Stiege 2' }]],
  ['another unit', [{ unit_number: '5' }], [{ floor: 2, unit_number: '6' }]],
  ['a unit number on one side', [{ unit_number: '5' }], [{ floor: 2 }]],
  ['two withdrawn floors', [{ floor: 2 }, { floor: 3 }], [{}]],
  ['a withdrawn ad for a third floor', [{}, { floor: 3 }], [{ floor: 2 }]],
  ['two withdrawn prices without a floor', [{}, { price_total: 290000 }], [{ floor: 2 }]],
  ['two withdrawn ads at one price', [{}, {}], [{ floor: 2 }]],
  ['another door after a slash', [{ address: 'Beispielstraße 24/1/5' }], [{ address: 'Beispielstraße 24/2/6', floor: 2 }]],
  ['another unit in the address', [{ address: 'Beispielstraße 24, Top 5, 1100 Wien' }], [{ address: 'Beispielstraße 24, Top 6, 1100 Wien', floor: 2 }]],
  ['another unit after the city', [{ address: 'Beispielstraße 24, 1100 Wien, Top 5' }], [{ address: 'Beispielstraße 24, 1100 Wien, Top 6', floor: 2 }]],
  ['two withdrawn ads on one floor', [{ floor: 2 }, { floor: 2, price_total: 290000 }], [{}]],
  ['a linked copy in another staircase', [{ address: 'Beispielstraße 24, Stiege 1' }], [{ address: 'Beispielstraße 24, Stiege 1', floor: 2, property_id: 'p' },
    { property_id: 'p', source: 'other', title: 'Altbau, Stiege 2' }]],
  ['a withdrawn ad that names two floors', [{ purchase_description: 'Maisonette im 2. und 3. Stock.' }], [{ floor: 2 }]],
  ['a current ad that names two floors', [{ floor: 2 }], [{ purchase_description: 'Maisonette im 2. und 3. Stock.' }]],
  ['a district label', [{ address: 'Bezirk 10, 1100 Wien' }], [{ address: 'Bezirk 10, 1100 Wien', floor: 2 }]],
  ['a district name', [{ address: 'Favoriten 10' }], [{ address: 'Favoriten 10', floor: 2 }]],
  ['a street number that only another publisher states', [{}], [{ address: 'Beispielstraße, 1100 Wien', floor: 2 }, { source: 'other', floor: 2 }]],
  ['a withdrawn floor in words', [{ purchase_description: 'Die Wohnung liegt im dritten Stock.' }], [{ floor: 2 }]],
  ['a current floor in words', [{ floor: 2 }], [{ purchase_description: 'Schöne Erdgeschosswohnung mit Garten.' }]],
  ['a second current flat under another spelling', [{}], [{ floor: 2 }, { address: 'Beispielstr. 24', floor: 3 }]],
  ['a second withdrawn flat without a street number', [{}, { address: 'Beispielstraße', price_total: 290000 }], [{ floor: 2 }]],
  ['two current floors', [{}], [{ floor: 2 }, { floor: 3 }]],
  ['a linked copy on another floor', [{ floor: 2 }], [{ property_id: 'p' }, { property_id: 'p', source: 'other', title: 'Altbau', floor: 3 }]],
  ['another publisher', [{ source: 'other' }], [{ floor: 2 }]],
  ['only a district', [{ address: '1100 Wien' }], [{ address: '1100 Wien', floor: 2 }]],
  ['only a numbered district', [{ address: 'Wien 10' }], [{ address: 'Wien 10', floor: 2 }]],
  ['a street without a number', [{ address: 'Beispielstraße' }], [{ address: 'Beispielstraße', floor: 2 }]],
  ['only a round size', [{ area_m2: 60 }], [{ area_m2: 60, floor: 2 }]],
  ['a generic headline', [{ title: 'Helle Wohnung' }], [{ title: 'Helle Wohnung', floor: 2 }]],
])('does not date a repost by %s', (_, past, now) => {
  expect(repostRows(past, now).map(row => row.first_scraped_at)).toEqual(now.map(() => repostedAt));
});

it('gives the date to the ad that also omits the floor, not to a second current home', () => {
  expect(repostRows([{}], [{ floor: 2 }, { price_total: 260000 }]).map(row => row.first_scraped_at)).toEqual([repostedAt, withdrawnAt]);
});

it('shares the oldest date with a second publisher at another price, but not between two homes of one publisher', () => {
  const ad = { ...flat, title: 'Helle Wohnung', area_m2: 60.5 };
  const dates = (source: string) => mergeCopies([buyerAd({ ...ad, first_scraped_at: 1690000000 }),
    buyerAd({ ...ad, _id: 'b', source, price_total: 249000, first_scraped_at: 1699000000 })]).map(row => row.first_scraped_at);
  expect(dates('second')).toEqual([1690000000, 1690000000]);
  expect(dates('first')).toEqual([1690000000, 1699000000]);
});

it('links a street-only copy to a unique matching portal ad and retains its entrance and earliest date', () => {
  const long = { ...flat, title: 'Kompakte Wohnung in ruhiger Lage nahe der U-Bahn', address: 'Beispielstraße 24, 1100 Wien', floor: '1. Stock' };
  const short = { ...long, address: 'Beispielstraße, 1100 Wien', source: 'other', floor: null, _id: 'copy', first_scraped_at: 1650000000 };
  for (const pair of [[long, short], [short, long]]) {
    const rows = mergeCopies(pair.map(buyerAd));
    expect(rows).toHaveLength(2);
    expect(distinctHomes(rows)).toHaveLength(1);
    for (const row of rows) expect(row).toMatchObject({ building: buyerAd(long).building, first_scraped_at: short.first_scraped_at, floor: long.floor });
  }
  const first = pastSightings([{ ...short, _id: 'archive', first_scraped_at: 1600000000 }]);
  expect(mergeCopies([buyerAd(long), buyerAd(short)], first).map(row => row.first_scraped_at)).toEqual([1600000000, 1600000000]);
  for (const change of [{ address: 'Beispielstraße 25' }, { floor: '3. Stock' }, { price_total: 250000 },
    { address: 'Andere Straße' }, { source: 'first' }, { rooms: 3 }]) {
    expect(distinctHomes(mergeCopies([buyerAd(long), buyerAd({ ...short, ...change })]))).toHaveLength(2);
  }
  expect(distinctHomes(mergeCopies([buyerAd(long), buyerAd(short),
    buyerAd({ ...long, address: 'Beispielstraße 25', _id: 'third' })]))).toHaveLength(3);
  expect(distinctHomes(mergeCopies([
    buyerAd({ ...long, address: 'Beispielstraße 24, Stiege 1', unit_number: '7' }),
    buyerAd({ ...short, address: 'Beispielstraße, Stiege 2', unit_number: '7' }),
  ]))).toHaveLength(2);
});

it('keeps archive dates for the same staircase and unit on street-only ads', () => {
  const ad = { ...flat, title: 'Neubauwohnung in ruhiger Lage direkt bei der U-Bahn', area_m2: 60.33,
    address: 'Beispielstraße, 1100 Wien', purchase_description: 'Stiege 1, Top 7', first_scraped_at: 1700000000 };
  const full = { ...ad, _id: 'full', source: 'other', address: 'Beispielstraße 24, 1100 Wien' };
  const seen = (text: string, price_total: number) => mergeCopies([buyerAd(ad), buyerAd(full)], pastSightings([
    { ...ad, _id: 'old', price_total, purchase_description: text, first_scraped_at: 1600000000 },
  ])).map(row => row.first_scraped_at);
  expect(seen('Stiege 1, Top 7', 265000)).toEqual([1600000000, 1600000000]);
  expect(seen('Stiege 2, Top 7', flat.price_total)).toEqual([1700000000, 1700000000]);
  expect(seen('Stiege 1, Top 8', 265000)).toEqual([1700000000, 1700000000]);
});

const shared = { ...flat, title: 'Altbauflair zum Einziehen – 3 Zimmer nahe Park', area_m2: 66 };
const portals = [
  { ...shared, _id: 'a', source: 'willhaben', address: 'Wien, 10. Bezirk, Favoriten' },
  { ...shared, _id: 'b', source: 'findmyhome', address: 'Beispielgasse 24/7 1100 Wien', title: 'Altbauflair zum Einziehen - 3 Zimmer nahe Park - Objektnr. 5807016' },
  { ...shared, _id: 'c', source: 'immo_kurier', address: 'Beispielgasse, 1100 Wien', first_scraped_at: 1600000000 },
  { ...shared, _id: 'd', source: 'wohnnet', address: '1100 Wien, Favoriten' },
];
const homesOf = (...ads: object[]) => distinctHomes(mergeCopies(ads.map(ad => buyerAd(ad)))).length;

it('shows one home when four portals print its headline and address differently', () => {
  const rows = mergeCopies(portals.map(ad => buyerAd(ad)));
  expect(new Set(rows.map(row => row.building)).size).toBe(1);
  expect(distinctHomes(rows)).toHaveLength(1);
  for (const row of rows) expect(row).toMatchObject({ address: portals[1].address, first_scraped_at: 1600000000 });
  expect(homesOf(portals[1], { ...portals[3], address: 'Beispielgasse 24, Top 7, 1100 Wien' })).toBe(1);
  // No portal needs to name the street.
  expect(homesOf(portals[0], portals[3])).toBe(1);
});

it.each([
  ['another street', { address: 'Andere Gasse, 1100 Wien' }], ['another door', { address: 'Beispielgasse 24/8, 1100 Wien' }], ['another price', { price_total: 255000 }], ['another size', { area_m2: 67 }],
  ['a second home of one publisher', { source: 'findmyhome', address: '1100 Wien' }],
  ['a short headline', { title: 'Altbauwohnung' }],
])('keeps %s apart', (_, change) => {
  expect(homesOf(portals[1], { ...portals[3], ...change })).toBe(2);
});

it('keeps copies that name different floors, staircases or doors apart', () => {
  expect(homesOf({ ...portals[0], address: 'Beispielgasse 24, Top 1–2' }, { ...portals[3], address: 'Beispielgasse 24, Top 12' })).toBe(2);
  for (const [one, two] of [['1. Stock', '2. Stock'], ['Stiege 1', 'Stiege 2'], ['Top 4', 'Top 5']])
    expect(homesOf({ ...portals[0], purchase_description: one }, { ...portals[3], purchase_description: two })).toBe(2);
});

it.each(['Baugenehmigter Rohdachboden! Traumblick!', 'Baubewilligter DG-Ausbau | 5 Wohnungen', 'Aufstockung und Dachgeschoß-Ausbau',
  'GESCHÄFTSLOKAL ODER BÜRO IM SOUTERRAIN - Objektnr. 5815496', 'Saniertes Eck-Geschäftslokal im Wohnhaus', 'Geschäftslokal im Loftstil'])('makes no price claim for %s', title => {
  const ad = buyerAd({ ...flat, title, rooms: null });
  expect(ad).toMatchObject({ not_a_home: expect.stringMatching(/^(Attic to convert|Business premises)$/), price_excluded: true });
  expect(moveInStatus(ad)).toContain(ad.not_a_home);
});

it.each(['Dachgeschossausbau im Erstbezug', '3 Zimmer mit bewilligter Dachterrasse', 'Zwei Wohnungen plus Rohdachboden', 'Altbauloft mit Rohdachboden',
  'WOHNEN / BÜRO / PRAXIS', 'Büro oder Wohnung in Toplage', 'Altbau nahe Bürozentrum'])('still treats %s as a home', title => {
  expect(buyerAd({ ...flat, title })).toMatchObject({ not_a_home: null, price_excluded: false });
});

it.each(['Rücklage: € 52.300', 'Stand der Rücklage: € 850', 'Rücklage per 31.12.2025: EUR 950', 'Rücklage: EUR 0,50 / m²', 'Rücklage 4,12 € pro Nutzwert', 'Rücklage: € 640 jährlich',
  'Rücklage: € 40, Rücklage: € 55', 'Betriebskosten inkl. Rücklage 44,55 €', 'Rücklage Garage: € 25,35', 'Rücklage pro Jahr: € 640', 'Rücklage: € 30 bis € 60', 'Die Rücklage beträgt € 900'])(
  'does not take a balance, a rate or a share for the monthly reserve: %s', purchase_description => {
    expect(buyerAd({ ...flat, purchase_description }).ruecklage_eur_month).toBeUndefined();
  });

it('prefers the gross running costs in the text to the same amount without VAT', () => {
  const stored = { ...flat, betriebskosten: 125.13, purchase_description: 'Betriebskosten : € 137,64 inkl. 10% USt. p.M. derzeit' };
  expect(buyerAd(stored).betriebskosten).toBe(137.64);
  expect(buyerAd({ ...stored, betriebskosten: 180 }).betriebskosten).toBe(180);
  expect(buyerAd({ ...stored, ruecklage_eur_month: 20, purchase_description: 'Rücklage: € 15,00' }).ruecklage_eur_month).toBe(20);
});
