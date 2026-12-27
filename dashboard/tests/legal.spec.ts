import { expect, test } from '@playwright/test';
import { testOperator } from './operator-fixture';

const operatorFields = Object.values(testOperator);

function expectPrivate(html: string, email: string) {
  for (const value of ['mailto:', email, ...operatorFields]) {
    expect(html.includes(value)).toBe(false);
  }
}

test('ordinary pages do not publish personal contact details', async ({ request, page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Contact', exact: true }).click();
  await page.getByRole('button', { name: 'Show email address' }).click();
  const email = await page.locator('#imprint a[href^="mailto:"]').innerText();
  for (const path of ['/', '/de', '/mcp', '/mcp/account']) {
    const response = await request.get(path);
    expect(response.ok(), path).toBe(true);
    expectPrivate(await response.text(), email);
  }
});

for (const de of [false, true]) {
  const path = de ? '/legal?lang=de' : '/legal';
  test.describe(path, () => {
    test.use({ javaScriptEnabled: !de, viewport: { width: 360, height: 800 } });

    test('operator is in the HTML and email is available on request', async ({ page }) => {
      const initial = await page.goto(path + '#imprint');
      expect(initial!.headers()['cache-control']).toContain('no-store');
      const html = await initial!.text();
      await expect(page.getByText('Google Search Console')).toContainText(de ? 'Lesezugriff' : 'read-only access');
      await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
      const notice = page.locator('#imprint');
      const email = notice.getByRole('button', { name: de ? 'E-Mail-Adresse anzeigen' : 'Show email address' });
      await expect(email).toBeInViewport();
      await email.click();
      const link = notice.locator('a[href^="mailto:"]');
      await expect(link).toBeVisible();
      expect(html).not.toContain('mailto:');
      const address = notice.locator('address');
      await expect(address).toBeVisible();
      await expect(page.getByRole('link', { name: 'Vertrag widerrufen' })).toHaveAttribute('href', '/withdraw');
      for (const value of operatorFields) await expect(address).toContainText(value);
      for (const value of operatorFields) expect(html).toContain(value);
    });
  });
}

test('a failed disclosure keeps the legal notice available for a retry', async ({ page }) => {
  const ready = page.waitForResponse(r => r.url().endsWith('/api/account'));
  await page.goto('/legal#imprint');
  await ready;
  await page.route('**/legal', route => route.fulfill({ status: 503, body: 'Unavailable' }), { times: 1 });
  const button = page.getByRole('button', { name: 'Show email address' });
  await button.click();
  const notice = page.locator('#imprint');
  await expect(notice.getByRole('alert')).toContainText('Please try again');
  await expect(notice.locator('address')).toBeVisible();
  await button.click();
  await expect(notice.locator('address')).toContainText(testOperator.SITE_OPERATOR_ADDRESS);
  await expect(notice.getByRole('alert')).toHaveCount(0);
});
