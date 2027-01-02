import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { test, expect } from './streamed-page';
import { MongoClient, type Document } from 'mongodb';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const api = '/api/admin/usage';
const DAY = 86400000;

test('only an admin gets the header link and the usage counts', async ({ context, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const accounts = db.collection<Document & { _id: string }>('web_accounts');
  const id = 'acct_' + digest(random()), other = 'acct_' + digest(random());
  const admin = random(), guest = random();
  const fixture = 'usage_' + randomBytes(4).toString('hex');
  const now = new Date();
  const usage = db.collection<Document & { _id: string }>('usage_days');
  const usageRow = { 'mcp.chatgpt.requests': 3, 'mcp.chatgpt.searches': 2, 'mcp.chatgpt.refused': 1, ['limited.' + fixture]: 5 };
  const soon = new Date(now.getTime() + 300000);
  const past = new Date(now.getTime() - 300000);
  const profile = { email: 'alex@example.org', name: 'Alex', created_at: now, last_sign_in: now };
  // What each collection gains, and the counts that must move by exactly that much.
  const seeded: Record<string, { rows: Document[]; day?: string; totals: Record<string, number> }> = {
    web_accounts: { day: 'accounts', totals: { accounts: 2, signedIn24h: 1, signedIn7d: 1, signedIn30d: 2 }, rows: [
      { _id: 'acct_' + digest(random()), created_at: now, last_sign_in: now },
      { _id: 'acct_' + digest(random()), created_at: now, last_sign_in: new Date(now.getTime() - 10 * DAY) },
    ] },
    // Older rows may hold the date as text.
    saved_searches: { day: 'searches', totals: { searches: 2 }, rows: [{ created_at: now }, { created_at: now.toISOString() }] },
    alert_subscriptions: { day: 'alerts', totals: { alerts: 1 }, rows: [{ created_at: now }] },
    upgrade_requests: { day: 'upgrades', totals: { upgrades: 1 }, rows: [{ _id: fixture, created_at: now }] },
    mcp_feedback: { day: 'feedback', totals: { feedback: 2 }, rows: [{ _id: fixture, created_at: now }, { _id: fixture + '2', created_at: now }] },
    // A suspended seat keeps its paid period but is not paid access. Checkout only uses 1 to 50, and free profiles 0 and below.
    mcp_seats: { day: 'seats', totals: { seats: 3, seatsPaid: 1, seatsUsed7d: 1, calls: 12 }, rows: [
      { _id: 1000 + randomBytes(4).readUInt32BE(), created_at: now, state: 'active', paid_until: soon, last_used: now, calls: 7 },
      { _id: 1000 + randomBytes(4).readUInt32BE(), created_at: now, state: 'suspended', paid_until: soon, calls: 5 },
      { _id: 1000 + randomBytes(4).readUInt32BE(), created_at: now, state: 'reserved', last_used: new Date(now.getTime() - 8 * DAY) },
    ] },
    shortlist_previews: { totals: { previews: 1 }, rows: [{ _id: fixture, expires: soon }, { _id: fixture + 'old', expires: past }] },
    shortlist_quotes: { totals: { quotes: 1 }, rows: [{ _id: fixture, expires: soon }, { _id: fixture + 'old', expires: past }] },
    shortlist_orders: { totals: { orders: 1 }, rows: [{ _id: fixture, owner: fixture, status: 'paid' }] },
    shortlist_saved: { totals: { saved: 1 }, rows: [{ _id: fixture, owner: fixture }] },
    market_passes: { totals: { passes: 1 }, rows: [{ _id: fixture, created_at: now, expires_at: soon }, { _id: fixture + 'old', expires_at: past }] },
  };
  const signIn = (value: string) => context.addCookies([{ name: 'immo_session', value, url: baseURL! }]);
  const header = page.getByRole('navigation', { name: 'Main' });
  const home = async () => {
    const ready = page.waitForResponse(r => r.url().endsWith('/api/account'));
    await page.goto('/');
    await ready;
    await expect(header.getByRole('link', { name: 'My profile' })).toBeVisible();
  };
  try {
    await accounts.insertMany([
      { ...profile, _id: id, sessions: [{ digest: digest(admin), expires: soon }] },
      { ...profile, _id: other, sessions: [{ digest: digest(guest), expires: soon }] },
    ]);
    execFileSync(process.execPath, ['scripts/profile-admin.mjs', 'grant', id],
      { env: { ...process.env, MONGODB_URI: uri }, stdio: 'pipe' });

    // Same refusals as /api/admin/scan-stats.
    expect((await page.request.get(api)).status()).toBe(401);
    await signIn(guest);
    expect((await page.request.get(api)).status()).toBe(401);
    expect((await (await page.request.get('/api/account')).json()).admin).toBe(false);
    await home();
    await expect(header.getByRole('link', { name: 'Admin' })).toHaveCount(0);

    await signIn(admin);
    expect((await page.request.get(api, { headers: { 'X-Immo-Profile': 'stale' } })).status()).toBe(403);
    expect((await page.request.get(api, { headers: { origin: 'https://other.invalid' } })).status()).toBe(403);
    const read = async () => {
      const response = await page.request.get(api);
      expect(response.status()).toBe(200);
      const text = await response.text();
      // Counts only: no profile data may leave the database.
      expect(text).not.toMatch(/alex|example\.org|acct_/i);
      return JSON.parse(text) as { days: { date: string; counts: Record<string, number> }[]; totals: Record<string, number>;
        mcp: { name: string; requests: number; searches: number; refused: number }[]; limited: { action: string; blocked: number }[] };
    };
    const before = await read();
    for (const [name, { rows }] of Object.entries(seeded)) {
      await db.collection<Document>(name).insertMany(rows.map(row => ({ ...row, fixture })));
    }
    const today = now.toISOString().slice(0, 10);
    // Too old for the report, so it must not count.
    const oldDay = new Date(now.getTime() - 14 * DAY).toISOString().slice(0, 10);
    for (const _id of [today, oldDay]) await usage.updateOne({ _id }, { $inc: usageRow }, { upsert: true });
    const after = await read();
    expect(after.mcp.map(row => row.name)).toEqual(['chatgpt', 'claude', 'web', 'other']);
    for (const [key, by] of [['requests', 3], ['searches', 2], ['refused', 1]] as const) {
      expect(after.mcp[0][key] - before.mcp[0][key], key).toBe(by);
    }
    expect(after.limited).toContainEqual({ action: fixture, blocked: 5 });
    expect(after.days).toHaveLength(14);
    expect(after.days[0].date).toBe(today);
    const moved = Object.fromEntries(Object.keys(after.totals).map(key => [key, after.totals[key] - before.totals[key]]));
    expect(moved).toEqual(Object.assign({}, ...Object.values(seeded).map(s => s.totals)));
    const day = (stats: typeof after) => stats.days.find(row => row.date === today)?.counts ?? {};
    for (const { day: key, rows } of Object.values(seeded)) {
      if (key) expect(day(after)[key] - (day(before)[key] ?? 0), key).toBe(rows.length);
    }

    await home();
    await header.getByRole('link', { name: 'Admin', exact: true }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole('heading', { name: 'Usage', exact: true })).toBeVisible();

    const days = page.getByRole('table', { name: 'Activity per day, last 14 days' });
    await expect(days.locator('tbody tr')).toHaveCount(14);
    await expect(days.getByRole('columnheader')).toHaveText(['Day', 'New accounts', 'Saved searches', 'Alert subscriptions',
      'Upgrade requests', 'Feedback', 'New MCP seats']);
    const counts = day(after);
    await expect(days.locator('tbody tr').first().locator('th,td')).toHaveText([today,
      ...['accounts', 'searches', 'alerts', 'upgrades', 'feedback', 'seats'].map(key => String(counts[key]))]);

    const totals = page.getByRole('table', { name: 'Totals' });
    const total = (label: string) => totals.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label, exact: true }) })
      .getByRole('cell');
    for (const [label, key] of [['Accounts', 'accounts'], ['Upgrade requests', 'upgrades'], ['MCP calls on current seats', 'calls'],
      ['Shortlist previews (not yet expired)', 'previews'],
    ]) await expect(total(label), label).toHaveText(String(after.totals[key]));
    await expect(totals.locator('tbody tr')).toHaveCount(Object.keys(after.totals).length);

    const assistants = page.getByRole('table', { name: 'Free assistant access, last 14 days' });
    await expect(assistants.getByRole('row', { name: /^ChatGPT/ }).getByRole('cell')).toHaveText(
      ['requests', 'searches', 'refused'].map(key => String(after.mcp[0][key as 'requests'])));
    await expect(page.getByRole('table', { name: 'Blocked by rate limits' }).getByRole('row', { name: fixture }).getByRole('cell')).toHaveText('5');

    const analytics = page.getByRole('link', { name: 'Open Vercel Analytics' });
    await expect(analytics).toHaveAttribute('href', 'https://vercel.com/vladbrincoveanus-projects/immo-agent/analytics');
    await expect(analytics).toHaveAttribute('target', '_blank');
    await expect(analytics).toHaveAttribute('rel', 'noreferrer');
  } finally {
    await accounts.deleteMany({ _id: { $in: [id, other] } });
    await usage.updateMany({ ['limited.' + fixture]: 5 }, { $inc: { 'mcp.chatgpt.requests': -3, 'mcp.chatgpt.searches': -2, 'mcp.chatgpt.refused': -1 },
      $unset: { ['limited.' + fixture]: '' } });
    for (const name of Object.keys(seeded)) await db.collection(name).deleteMany({ fixture });
    await client.close();
  }
});
