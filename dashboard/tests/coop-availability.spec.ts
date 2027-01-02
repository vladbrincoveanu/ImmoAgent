import { createHash, randomBytes } from 'node:crypto';
import { test, expect } from './streamed-page';
import { MongoClient } from 'mongodb';

const URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const FIXTURE_ID = `${Date.now()}-${process.pid}`;
const FIXTURE_PREFIX = `https://fixture.invalid/coop-availability/${FIXTURE_ID}/`;
const FIXTURE_LABEL = `Availability fixture ${FIXTURE_ID}`;
const FIXTURE_URLS = [
  'developer-active',
  'developer-taken',
  'private-active',
  'private-taken',
  'private-reserved',
].map((suffix) => FIXTURE_PREFIX + suffix);

function doc(suffix: string, extra: Record<string, unknown> = {}) {
  return {
    url: FIXTURE_PREFIX + suffix,
    title: `${FIXTURE_LABEL} ${suffix}`,
    address: `Availabilitygasse ${suffix}, 1220 Wien`,
    bezirk: '1220',
    rooms: 3,
    area_m2: 80,
    price_total: 900,
    own_funds: 10000,
    bautraeger: 'FixtureBau',
    builder_url: FIXTURE_PREFIX + 'builder/' + suffix,
    image_url: '/vienna-small.webp',
    special_features: [],
    is_genossenschaft: true,
    buyable: false,
    coop_source: 'bautraeger_direct',
    source_enum: FIXTURE_LABEL,
    url_is_valid: true,
    listing_status: 'active',
    processed_at: Math.floor(Date.now() / 1000),
    ...extra,
  };
}

let client: MongoClient | undefined;

test.beforeAll(async () => {
  const nextClient = new MongoClient(URI);
  try {
    await nextClient.connect();
    client = nextClient;
    const listings = nextClient.db('immo').collection('listings');
    await listings.deleteMany({ url: { $in: FIXTURE_URLS } });
    await listings.insertMany([
      // Only a private transfer can carry a meaningful reservation.
      doc('developer-active', { transfer_status: 'reserved', processed_at: Date.now() - 1,
        deposit_eur: 2700, provider_checked_at: new Date('2026-12-21T12:00:00Z') }),
      doc('developer-taken', { listing_status: 'taken' }),
      doc('private-active', {
        coop_kind: 'private_transfer',
        coop_source: 'willhaben',
        description: `${FIXTURE_LABEL} active private transfer`,
        abloese_eur: 11200, transfer_status: 'active', transfer_checked_at: new Date('2026-12-21T12:00:00Z'),
      }),
      doc('private-taken', {
        coop_kind: 'private_transfer',
        transfer_status: 'reserved',
        coop_source: 'willhaben',
        description: `${FIXTURE_LABEL} taken private transfer`,
        listing_status: 'taken',
      }),
      // Older records may lack the source. Never present a transfer fee as a builder rent.
      doc('private-reserved', {
        coop_kind: 'private_transfer', transfer_status: 'reserved', coop_source: null,
        monthly_rent_eur: 890, price_total: 19000, processed_at: Date.now(),
      }),
    ]);
  } catch (error) {
    if (!client) await nextClient.close().catch(() => {});
    throw error;
  }
});

test.afterAll(async () => {
  const activeClient = client;
  client = undefined;
  if (!activeClient) return;
  try {
    await activeClient.db('immo').collection('listings')
      .deleteMany({ url: { $in: FIXTURE_URLS } });
  } finally {
    await activeClient.close().catch(() => {});
  }
});

test('/coop hides taken developer offers but keeps active offers', async ({ page }) => {
  await page.goto(`/coop?q=${encodeURIComponent(FIXTURE_LABEL)}`);

  await expect(page.getByTestId('coop-item')).toHaveCount(1);
  await expect(page.getByTestId('coop-address')).toContainText('developer-active');
  await expect(page.getByTestId('coop-item')).toContainText('+ €2,700 deposit');
  await expect(page.getByTestId('coop-item')).toContainText('Checked 21 Dec 2026');
  await expect(page.locator('body')).not.toContainText('developer-taken');

  const mapResponse = await page.request.get('/api/listings/map?genossenschaft=true&district=1220');
  expect(mapResponse.ok()).toBeTruthy();
  const mapPayload = await mapResponse.json();
  const fixtureMapRows = mapPayload.listings.filter((listing: { url: string }) =>
    listing.url.startsWith(FIXTURE_PREFIX),
  );
  expect(fixtureMapRows).toHaveLength(1);
  expect(fixtureMapRows[0].url).toBe(FIXTURE_URLS[0]);
});

test('/coop/private hides taken private transfers but keeps active transfers', async ({ page }) => {
  await page.goto(`/coop/private?q=${encodeURIComponent(FIXTURE_LABEL)}`);

  await expect(page.getByTestId('private-item')).toHaveCount(1);
  await expect(page.getByTestId('private-title')).toContainText('private-active');
  await expect(page.getByTestId('private-item')).toContainText('+ €11,200 Ablöse');
  await expect(page.getByTestId('private-item')).toContainText('Checked 21 Dec 2026');
  await expect(page.locator('body')).not.toContainText('private-taken');
  await expect(page.locator('body')).not.toContainText('private-reserved');
});

test('a reservation only hides private transfers on shared listing routes', async ({ request }) => {
  const rows = client!.db('immo').collection('listings');
  for (const [suffix, status] of [['developer-active', 200], ['private-active', 200], ['private-reserved', 404]] as const) {
    const row = await rows.findOne({ url: FIXTURE_PREFIX + suffix });
    expect((await request.get('/api/listings/' + row!._id)).status()).toBe(status);
  }
});

test('the Pro example never presents a private transfer fee as rent', async ({ page }) => {
  // An earlier spec may have left the shared homepage details without co-op flats.
  expect((await page.request.get('/api/listings/top?refresh=1')).ok()).toBe(true);
  await page.goto('/visit');
  const examples = page.getByRole('group', { name: 'Pro examples' });
  await examples.getByRole('button', { name: 'Co-op alert' }).click();
  await expect(examples).toContainText('€900/month');
  await expect(examples).not.toContainText('€19,000');
});

test('taken co-op rows remain included in Pro availability statistics', async ({ page, context, baseURL }) => {
  const seats = client!.db('immo').collection('mcp_seats');
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + 120000);
  try {
    await seats.insertOne({ reservation: FIXTURE_LABEL, state: 'active', paid_until: expires,
      alert_sessions: [{ digest: createHash('sha256').update(token).digest('hex'), expires }] });
    await context.addCookies([{ name: 'immo_alerts', value: token, url: baseURL! }]);
    const statsResponse = await page.request.get('/api/stats/taken');
    expect(statsResponse.ok()).toBeTruthy();
    const statsPayload = await statsResponse.json();
    const fixtureStats = statsPayload.by_source.find(
      (entry: { source: string }) => entry.source === FIXTURE_LABEL,
    );
    expect(fixtureStats).toMatchObject({ active: 2, taken: 2 });
  } finally {
    await seats.deleteOne({ reservation: FIXTURE_LABEL });
  }
});

test('default co-op feeds reuse results until a withdrawal is confirmed', async ({ request }) => {
  const rows = client!.db('immo').collection('listings');
  for (const [path, kind] of [['/coop', 'developer'], ['/coop/private', 'private']]) {
    const active = await rows.findOne({ url: FIXTURE_PREFIX + kind + '-active' });
    const taken = await rows.findOne({ url: FIXTURE_PREFIX + kind + '-taken' });
    const marker = FIXTURE_LABEL + ' ' + kind + '-active';
    const feed = async (url: string) => {
      const response = await request.get(url);
      expect(response.ok()).toBe(true);
      return response.text();
    };
    expect((await request.post('/api/listings/' + taken!._id + '/check')).status()).toBe(404);
    expect(await feed(path)).toContain(marker);
    await rows.updateOne({ _id: active!._id }, { $set: { listing_status: 'taken' } });
    expect(await feed(path)).toContain(marker);
    expect(await feed(path + '?q=' + encodeURIComponent(FIXTURE_LABEL))).not.toContain(marker);
    expect((await request.post('/api/listings/' + active!._id + '/check')).status()).toBe(404);
    expect(await feed(path)).not.toContain(marker);
  }
});
