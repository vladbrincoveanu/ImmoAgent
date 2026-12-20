import { expect, test, type APIRequestContext } from '@playwright/test';
import { MongoClient, type Collection } from 'mongodb';
import { randomUUID } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
// Fixtures are only ever written to a database on this machine.
const local = /^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri);

/** Gives every test in the calling spec file these listings, and removes them afterwards. */
export function seedListings(listings: () => { url: string }[]) {
  const run = randomUUID();
  const change = async (request: APIRequestContext, edit: (homes: Collection) => Promise<unknown>) => {
    const client = await MongoClient.connect(uri);
    try {
      const homes = client.db('immo').collection('listings');
      await edit(homes);
      // The default Listings, Map and co-op results are cached for a minute.
      // Refresh clears the purchases; checking a withdrawn co-op offer clears /coop.
      const { insertedId } = await homes.insertOne({
        run, url: 'https://fixture.invalid/' + randomUUID(), is_genossenschaft: true, url_is_valid: false });
      try {
        expect((await request.post('/api/listings/' + insertedId + '/check')).status()).toBe(404);
      } finally {
        await homes.deleteOne({ _id: insertedId });
      }
      expect((await request.get('/api/listings/top?refresh=1')).ok()).toBe(true);
    } finally {
      await client.close();
    }
  };
  test.beforeAll(async ({ request, baseURL }) => {
    test.skip(!local || !baseURL?.includes('localhost'), 'local database only');
    const rows = listings().map(listing => ({ ...listing, run }));
    await change(request, async homes => {
      // listings.url is unique: clear this fixture's rows left by an interrupted run, never a scraped listing.
      await homes.deleteMany({ url: { $in: rows.map(row => row.url) }, run: { $exists: true } });
      await homes.insertMany(rows);
    });
  });
  test.afterAll(async ({ request, baseURL }) => {
    if (local && baseURL?.includes('localhost')) await change(request, homes => homes.deleteMany({ run }));
  });
}

/**
 * Six flats for sale in two districts, for tests that only need the dashboard to show something.
 * Each has a similarly priced flat in its district, and the cheapest is well below its district average.
 */
export function purchases() {
  const now = Math.floor(Date.now() / 1000);
  const flat = (i: number, bezirk: string, address: string, price_total: number, more: object = {}) => ({
    title: 'Fixture flat ' + i, url: 'https://fixture.invalid/flat/' + randomUUID(), source_enum: 'willhaben',
    bezirk, address, price_total, area_m2: 70, rooms: 3, score: 60 + i, image_url: '/vienna-small.webp',
    processed_at: now - i * 86400, first_scraped_at: now - (i + 4) * 86400, url_is_valid: true,
    estimated_down_pct: 20, estimated_down_pct_kimv: 20, estimated_equity_eur: price_total / 5,
    bank_score_confidence: 'high', ubahn_walk_minutes: 4, ...more,
  });
  return [
    // Registered entrances, so these get an exact pin and a walking route.
    flat(1, '1010', 'Schottengasse 1, 1010 Wien', 300000, { coordinate_source: 'exact', coordinates: { lat: 48.2138, lon: 16.3637 } }),
    flat(2, '1010', 'Wipplingerstraße 20, 1010 Wien', 400000, { coordinate_source: 'exact', coordinates: { lat: 48.2128, lon: 16.3701 },
      price_history: [{ price_total: 430000, date: now - 30 * 86400 }] }),
    flat(3, '1010', 'Tuchlauben 8, 1010 Wien', 520000, { coordinate_source: 'exact', coordinates: { lat: 48.2103, lon: 16.3705 } }),
    flat(4, '1020', 'Praterstraße 30, 1020 Wien', 280000, { coordinate_source: 'exact', coordinates: { lat: 48.2152, lon: 16.3838 } }),
    flat(5, '1020', 'Taborstraße 20, 1020 Wien', 380000, { coordinate_source: 'exact', coordinates: { lat: 48.2169, lon: 16.3806 } }),
    // No coordinates: the map places it at the district centre.
    flat(6, '1020', '1020 Wien', 440000),
  ];
}

/**
 * Co-op offers for the /coop specs: two confirmed rentals that must show, and six rows that must not.
 * /coop lists only co-op units confirmed as rentals (buyable:false), in Vienna, of a livable size.
 */
export function coopOffers() {
  const now = Math.floor(Date.now() / 1000);
  return [
    {
      // VISIBLE #2 (older). Rental, no builder_url -> link falls back to the mygewo offer page.
      url: 'https://mygewo.at/genossenschaftswohnungen/angebot/genossenschaftswohnung-wien-3-zimmer-70-09-m2-oesw-e34fe1a4-5ecc-48cd-8378-a4958f5b7be8',
      title: 'Erzherzog-Karl-Straße 140, 1220 Wien – 3 Zimmer · 70 m² · OESW',
      address: 'Erzherzog-Karl-Straße 140, 1220 Wien',
      bezirk: '1220', rooms: 3, area_m2: 70.09, price_total: 945, own_funds: 2922,
      bautraeger: 'OESW', special_features: ['Balkon'], is_genossenschaft: true, buyable: false,
      source_enum: 'genossenschaft', coop_source: 'bautraeger_direct',
      url_is_valid: true, processed_at: now - 3 * 86400,
    },
    {
      // VISIBLE #1 (newest). Rental with builder_url -> links to the builder's page.
      url: 'https://mygewo.at/genossenschaftswohnungen/angebot/genossenschaftswohnung-wien-3-zimmer-63-m2-oevw-85a5472f-3ed9-42f4-8b4f-633571cec0d9',
      title: 'Thomas-Morus-Gasse 2-12, 1130 Wien – 3 Zimmer · 63 m² · OEVW',
      address: 'Thomas-Morus-Gasse 2-12, 1130 Wien',
      bezirk: '1130', rooms: 3, area_m2: 63, price_total: 550, own_funds: 2702,
      bautraeger: 'OEVW', special_features: ['Terrasse'], is_genossenschaft: true, buyable: false,
      source_enum: 'genossenschaft', coop_source: 'bautraeger_direct',
      builder_url: 'https://www.oevw.at/suche/6127-leopoldauer-strasse-157a-2-23',
      url_is_valid: true, processed_at: now - 3600,
    },
    {
      // EXCLUDED: real rental (buyable:false), normal apartment size — but OUTSIDE
      // Wien — the exact class of bug the user hit (a Steyr/Familienwohnbau unit
      // leaking onto /coop). area_m2 is a normal 65 (not tiny) so this row is
      // excluded ONLY by the bezirk guard, proving that guard independently of the
      // area floor (see GARAGE-CONTROL below for the area floor in isolation).
      url: 'https://mygewo.at/genossenschaftswohnungen/angebot/STEYR-CONTROL-nonwien',
      title: 'STEYR-CONTROL Schweizergasse 2a', address: '4400 Steyr, Schweizergasse 2a',
      bezirk: '4400', rooms: 2, area_m2: 65, price_total: 600, is_genossenschaft: true,
      buyable: false, bautraeger: 'Familienwohnbau', source_enum: 'genossenschaft',
      coop_source: 'bautraeger_direct', url_is_valid: true, processed_at: now,
    },
    {
      // EXCLUDED: real Wien rental (buyable:false) but too small to be housing
      // (a parking/storage unit mis-tagged as a Wohnung).
      url: 'https://mygewo.at/genossenschaftswohnungen/angebot/GARAGE-CONTROL-1100',
      title: 'GARAGE-CONTROL 1100 Wien', address: '1100 Wien', bezirk: '1100',
      rooms: 1, area_m2: 12.5, price_total: 60, is_genossenschaft: true, buyable: false,
      bautraeger: 'Familienwohnbau', source_enum: 'genossenschaft',
      coop_source: 'bautraeger_direct', url_is_valid: true, processed_at: now,
    },
    {
      // EXCLUDED: buy-option unit (buyable:true) — the exact thing the user rejects.
      url: 'https://mygewo.at/genossenschaftswohnungen/angebot/BUYOPTION-neues-leben-1100-eo',
      title: 'BUYOPTION-CONTROL Columbusgasse 1100 Wien', address: '1100 Wien',
      bezirk: '1100', rooms: 2, area_m2: 50, price_total: 778, is_genossenschaft: true,
      buyable: true, source_enum: 'genossenschaft', coop_source: 'bautraeger_direct',
      builder_url: 'https://www.wohnen.at/immobilienangebot/1100-wien-miete-mit-eo',
      url_is_valid: true, processed_at: now,
    },
    {
      // EXCLUDED: legacy row scraped before the buyable flag (field absent).
      url: 'https://mygewo.at/genossenschaftswohnungen/angebot/LEGACY-no-buyable-1210',
      title: 'LEGACY-CONTROL 1210 Wien', address: '1210 Wien', bezirk: '1210',
      rooms: 2, area_m2: 55, price_total: 600, is_genossenschaft: true,
      source_enum: 'genossenschaft', coop_source: 'bautraeger_direct',
      url_is_valid: true, processed_at: now,
    },
    {
      // EXCLUDED: normal purchase listing (not tagged co-op).
      url: 'https://www.willhaben.at/iad/x-not-coop',
      title: 'Eigentumswohnung 1010 Wien', address: '1010 Wien', bezirk: '1010',
      rooms: 2, area_m2: 60, price_total: 450000, is_genossenschaft: false,
      source_enum: 'willhaben', url_is_valid: true, processed_at: now,
    },
    {
      // EXCLUDED: mis-tagged Willhaben "co-op" (coop_source:'willhaben').
      url: 'https://www.willhaben.at/iad/x-willhaben-coop-eigentum',
      title: 'WILLHABEN-COOP-CONTROL Eigentum 1020 Wien', address: '1020 Wien',
      bezirk: '1020', rooms: 3, area_m2: 75, price_total: 389000,
      is_genossenschaft: true, buyable: false, source_enum: 'willhaben', coop_source: 'willhaben',
      url_is_valid: true, processed_at: now,
    },
  ].map(row => ({ ...row, image_url: '/vienna-small.webp' }));
}
