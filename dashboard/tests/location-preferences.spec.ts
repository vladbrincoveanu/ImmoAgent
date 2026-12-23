import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

test('area choices saved before the panel was removed no longer apply, while address corrections still work', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const accounts = client.db('immo').collection<{ _id: string }>('web_accounts');
  const token = randomBytes(32).toString('base64url');
  const _id = 'acct_' + digest(token);
  const areas = { districts: { 1010: 15 }, graetzl: { 201: 0 } };
  const addresses = { ['a'.repeat(24)]: 'Praterstraße 1' };
  try {
    await accounts.insertOne({ _id, name: 'Anna Test', email: 'anna@example.org', created_at: new Date(), last_sign_in: new Date(),
      sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }],
      ranking: { ...areas, addresses } } as never);
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);

    const saved = page.waitForResponse(r => r.url().endsWith('/api/account/ranking'));
    await page.goto('/dashboard');
    expect(await (await saved).json()).toEqual({ addresses });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Location preferences')).toHaveCount(0);

    await page.goto('/dashboard?district=1010');
    // Homes from the previous search stay clickable until these results arrive.
    await expect(page.locator('.listing-card')).toHaveCount(3);
    await page.locator('.listing-card a').first().click();
    const dialog = page.getByRole('dialog', { name: 'Property details' });
    await expect(page).toHaveURL(/listing=[a-f0-9]{24}/);
    const id = new URL(page.url()).searchParams.get('listing')!;
    await expect(dialog.getByText('Area · 8 of 15')).toBeAttached();
    const ranking = async () => (await accounts.findOne({ _id }) as never as { ranking: object }).ranking;
    await dialog.getByLabel('Private address correction').fill('Schottengasse 1');
    await dialog.getByRole('button', { name: 'Save home and address' }).click();
    await expect(dialog.getByText('Entrance verified.')).toBeVisible();
    expect(await ranking()).toEqual({ ...areas, addresses: { ...addresses, [id]: 'Schottengasse 1' } });
    await dialog.getByLabel('Private address correction').fill('');
    await dialog.getByRole('button', { name: 'Remove correction' }).click();
    await expect(dialog.getByText('Correction removed.')).toBeVisible();
    expect(await ranking()).toEqual({ ...areas, addresses });

    await page.goto('/dashboard/listings/' + id + '?ranking=location');
    await expect(page.getByText('Area · 8 of 15')).toBeAttached();
  } finally {
    await accounts.deleteOne({ _id });
    await client.close();
  }
});
