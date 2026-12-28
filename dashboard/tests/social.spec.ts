import { createHash, randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { test, expect } from '@playwright/test';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const api = '/api/admin/social';

test('a live admin session can prepare both posts without connecting or publishing', async ({ context, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const token = random(), id = 'acct_' + hash(random()), tag = 'Social ' + random();
  const accounts = db.collection<{ _id: string; name: string; admin: boolean; sessions: object[] }>('web_accounts');
  const posts = db.collection<{ _id: string; text: string; status: string; version: number }>('social_posts');
  const headers = { origin: baseURL!, 'X-Immo-Profile': hash('form/' + token) };
  try {
    expect((await page.request.post(api, { headers })).status()).toBe(403);
    expect((await page.request.get(api + '?image=test')).status()).toBe(403);
    expect((await page.request.get(api + '?video=test')).status()).toBe(403);
    expect((await page.request.get(api + '?comparison')).status()).toBe(403);
    expect((await page.request.post('/api/social/due')).status()).toBe(403);
    await accounts.insertOne({ _id: id, name: 'Tester', admin: false,
      sessions: [{ digest: hash(token), expires: new Date(Date.now() + 300000) }] });
    await context.addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    expect((await page.request.post(api, { headers })).status()).toBe(403);
    await accounts.updateOne({ _id: id }, { $set: { admin: true } });
    expect((await page.request.post(api, { headers: { ...headers, origin: 'https://other.invalid' } })).status()).toBe(403);
    expect((await page.request.post(api, { headers: { ...headers, 'X-Immo-Profile': 'stale' } })).status()).toBe(403);

    await page.goto('/admin');
    await page.getByRole('link', { name: 'Social posts', exact: true }).click();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(button('Save draft')).toBeVisible();
    if (await button('Load example').count()) await button('Load example').click();
    await expect(page.getByLabel('Caption')).toHaveValue(/13\. Dezember 2026/);
    await page.getByLabel('Caption').fill(tag);
    const upload = page.locator('input[type=file]');
    await upload.setInputFiles({ name: 'invalid.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('Plain text') });
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Choose a readable JPEG, PNG or WebP');
    await expect(button('Save draft')).toBeDisabled();
    await upload.setInputFiles('public/social/vienna-de-2026-12-13.jpg');
    await expect(page.getByRole('img', { name: 'Selected Instagram image' })).toBeVisible();
    await expect(page.locator('main img[src^="blob:"]')).toHaveCount(0);
    await button('Save draft').click();
    await expect(page.getByRole('article')).toContainText(tag);
    const photo = await posts.findOne({ text: tag });
    expect(photo?.status).toBe('draft');
    const path = api + '?image=' + photo!._id;
    const jpeg = await page.request.get(path);
    expect(jpeg.headers()['content-type']).toBe('image/jpeg');
    expect((await jpeg.body()).subarray(0, 2).toString('hex')).toBe('ffd8');
    expect((await page.request.get('/social-image/' + photo!._id)).status()).toBe(404);
    await button('Edit draft').click();
    await page.getByLabel('Alt text').fill('Revised description');
    await button('Save draft').click();
    await expect(page.getByRole('article')).toContainText('Revised description');
    expect(await posts.countDocuments({ text: tag })).toBe(1);
    const stale = await page.request.post(api, { headers, multipart: {
      id: photo!._id, version: String(photo!.version), action: 'publish', account: 'wrong',
    } });
    expect(stale.status()).toBe(400);
    await button('TikTok').click();
    await expect(button('Save draft')).toBeDisabled();
    await expect(button('Generate video and caption')).toBeVisible();
    await button('Instagram').click();
    await button('Reel').click();
    await button('Commute time').click();
    await expect(page.getByLabel('Extra minutes each way')).toHaveValue('20');
    await expect(upload).toHaveAttribute('accept', 'video/mp4');
    await button('Reddit · r/ImmoWien').click();
    await button('Load example').click();
    await expect(page.getByLabel('Post title')).toHaveValue(/Favoriten/);
    await page.getByLabel('Post text').fill(tag + ' Reddit');
    await button('Save draft').click();
    await expect(page.getByRole('article')).toContainText(tag + ' Reddit');
    await page.reload();
    await expect(page.getByRole('button').filter({ hasText: 'Favoriten' }).first()).toBeVisible();
    for (const width of [1440, 1024, 820, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await accounts.updateOne({ _id: id }, { $set: { admin: false } });
    expect((await page.request.get(path)).status()).toBe(403);
    expect((await page.request.post(api, { headers })).status()).toBe(403);
  } finally {
    await posts.deleteMany({ text: { $in: [tag, tag + ' Reddit'] } });
    await accounts.deleteOne({ _id: id });
    await client.close();
  }
});
