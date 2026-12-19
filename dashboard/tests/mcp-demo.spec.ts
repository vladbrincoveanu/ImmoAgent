import { expect } from '@playwright/test';
import { test } from './mcp-fixture';

const path = '/api/mcp/demo';
const headers = { Accept: 'application/json, text/event-stream' };

test('sample endpoint negotiates MCP, exposes one read-only tool and cannot switch to live data', async ({ request, mcp }) => {
  const post = async (method: string, params = {}, key?: string) => {
    const response = await request.post(path, {
      headers: { ...headers, ...(key && { Authorization: 'Bearer ' + key }) },
      data: { jsonrpc: '2.0', id: 1, method, params },
    });
    expect(response.status()).toBe(200);
    const raw = await response.text();
    return JSON.parse(raw.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? raw);
  };
  const init = await post('initialize', { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'sample-check', version: '1' } });
  expect(init.result.serverInfo.name).toBe('immo-wien-demo');
  const { tools } = (await post('tools/list')).result;
  expect(tools).toMatchObject([{ name: 'search_coops', annotations: { readOnlyHint: true } }]);
  const search = { name: 'search_coops', arguments: { districts: ['1020'], max_monthly_rent_eur: 950 } };
  const result = (await post('tools/call', search)).result.structuredContent;
  expect(result).toMatchObject({ sample: true, listings: [{ monthly_rent_eur: 845 }, { monthly_rent_eur: 950 }] });
  expect((await post('tools/call', search, mcp.key)).result.structuredContent).toEqual(result);
  expect((await post('tools/call', { ...search, arguments: { max_contribution_eur: 0 } })).result.structuredContent)
    .toMatchObject({ sample: true, listings: [{ contribution_eur: 0 }] });
  for (const name of ['send_feedback', 'market_insights', 'search_listings']) {
    const denied = await post('tools/call', { name, arguments: {} }, mcp.key);
    expect(denied.error || denied.result?.isError).toBeTruthy();
  }
  expect((await request.post('/api/mcp', { headers, data: {} })).status()).toBe(401);
  expect((await request.post(path, { headers: { ...headers, origin: 'https://other.invalid' }, data: {} })).status()).toBe(403);
});

test('connect deep link offers client configs and runs the example without a key on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/mcp#connect');
  const guide = page.locator('#connect');
  await expect(guide.getByRole('heading', { name: 'Connect your assistant' })).toBeInViewport();
  await expect(guide.getByRole('button', { name: 'Run sample search' })).toBeInViewport();
  for (const label of ['Claude Code', 'VS Code', 'Codex']) {
    await guide.getByRole('button', { name: label, exact: true }).click();
    const snippet = await guide.locator('pre').innerText();
    expect(snippet).toContain('https://immo-wien.xyz/api/mcp/demo');
    expect(snippet).not.toContain('Authorization');
    if (label === 'Codex') expect(snippet).toContain('[mcp_servers.');
    else expect(JSON.parse(snippet)[label === 'VS Code' ? 'servers' : 'mcpServers']).toBeTruthy();
    await expect(guide.locator('pre')).toBeVisible();
  }
  const response = page.waitForResponse(r => r.url().endsWith(path));
  await guide.getByRole('button', { name: 'Run sample search' }).click();
  expect((await response).ok()).toBe(true);
  await expect(guide.getByRole('table')).toContainText('€950');
  await expect(guide.getByRole('table')).toContainText('€845');
  await guide.getByRole('button', { name: 'Pro', exact: true }).click();
  await expect(guide.locator('pre')).toContainText('IMMO_WIEN_MCP_KEY');
  await expect(guide.locator('pre')).not.toContainText('/demo');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
