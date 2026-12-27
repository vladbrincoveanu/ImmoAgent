import type { Page } from '@playwright/test';

/** Follow Market's Pro link to the key form, which lives on the account page. */
export async function marketSignIn(page: Page) {
  await page.getByRole('link', { name: 'Already have Pro? Sign in' }).click();
  return page.getByRole('form', { name: 'Open market dashboard' });
}
