import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';

// React briefly keeps a hidden copy of a streamed section while revealing it, so locators can match twice.
export const test = base.extend({
  page: async ({ page }, use) => {
    const revealed = () => page.waitForFunction(() => !document.querySelector('body > div[hidden][id^="S:"]'));
    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    page.goto = async (...args) => { const response = await goto(...args); await revealed(); return response; };
    page.reload = async (...args) => { const response = await reload(...args); await revealed(); return response; };
    await use(page);
  },
});
