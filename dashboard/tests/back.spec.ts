import { test, expect, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

// Playwright turns off the browser's page cache, so send the event that a restored page gets.
async function back(page: Page) {
  await page.evaluate(() => {
    document.body.dataset.kept = 'yes';
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
}
const kept = (page: Page) => page.locator('body[data-kept]');
const checked = (page: Page) => page.waitForResponse(response => new URL(response.url()).pathname === '/api/account');

async function open(page: Page) {
  const first = checked(page);
  await page.goto('/legal');
  await first;
  // The answer reaches the page just after the response.
  await page.waitForTimeout(200);
}

test('Back keeps a page unless it can hold account data or a button is busy', async ({ page, baseURL }) => {
  await open(page);
  let account = checked(page);
  await back(page);
  await account;
  await page.waitForTimeout(500);
  await expect(kept(page)).toHaveCount(1);

  // Without a connection the page stays too.
  await page.route('**/api/account', route => route.abort());
  await back(page);
  await page.waitForTimeout(500);
  await expect(kept(page)).toHaveCount(1);
  await page.unroute('**/api/account');

  // The buyer left for the checkout with the button still busy.
  await page.evaluate(() => {
    const button = document.body.appendChild(document.createElement('button'));
    button.disabled = true;
  });
  account = checked(page);
  await back(page);
  await account;
  await expect(kept(page)).toHaveCount(0);

  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const accounts = client.db('immo').collection<{ _id: string }>('web_accounts');
  const token = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(token).digest('hex');
  const now = new Date();
  try {
    await accounts.insertOne({ _id: 'acct_' + digest, name: 'Anna Test', email: digest + '@example.org', created_at: now, last_sign_in: now,
      sessions: [{ digest, expires: new Date(Date.now() + 300000) }] } as never);
    // Someone signed in on another page, and later signs out again.
    await open(page);
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    await back(page);
    await expect(kept(page)).toHaveCount(0);
    await open(page);
    await page.context().clearCookies();
    await page.route('**/api/account', route => route.abort());
    await back(page);
    await expect(kept(page)).toHaveCount(0);
  } finally {
    await accounts.deleteOne({ _id: 'acct_' + digest });
    await client.close();
  }
});
