import { setTimeout as wait } from 'node:timers/promises';

const origin = 'https://immo-wien.xyz';
const market = origin + '/api/stats/market/warm';

function request(url, options) {
  return fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000), ...options });
}

async function warmMarket(query = '') {
  const identity = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  identity.searchParams.set('audience', market);
  const response = await request(identity, {
    headers: { authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
  });
  if (!response.ok) throw new Error('GitHub identity HTTP ' + response.status);
  const { value } = await response.json();
  const result = await request(market + query, {
    method: 'POST', headers: { authorization: 'Bearer ' + value }, signal: AbortSignal.timeout(65_000),
  });
  if (result.status !== 204) throw new Error('Market warm-up HTTP ' + result.status);
}

// An expired ISR page can return HTTP 200 while regeneration runs. Wait for
// the replacement with embedded results. Dynamic pages only cache their data.
async function warmPage(path, marker) {
  const response = await request(origin + path);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const body = await response.text();
  if (marker) {
    if (!body.includes(marker)) throw new Error('Missing default results');
    return;
  }
  // Vercel reports its edge cache. On the VPS Next.js reports its own.
  const cache = response.headers.get('x-vercel-cache') ?? response.headers.get('x-nextjs-cache');
  if (cache !== 'HIT') throw new Error('Page cache ' + cache);
  if (!body.includes('loadedAt')) throw new Error('Missing embedded results');
}

async function warm(name, load) {
  for (const delay of [0, 3_000, 6_000, 12_000, 30_000]) {
    if (delay) await wait(delay);
    try {
      await load();
      console.log(name, 'ready');
      return;
    } catch (error) {
      console.warn(name, error.message);
    }
  }
  process.exitCode = 1;
}

await Promise.all([
  warm('/', () => warmPage('/', 'class="budget-key"')),
  warm('/dashboard', () => warmPage('/dashboard')),
  warm('/dashboard/map', () => warmPage('/dashboard/map')),
  warm('/coop', () => warmPage('/coop', 'data-testid="coop-count"')),
  warm('/coop/private', () => warmPage('/coop/private', 'data-testid="private-count"')),
  warm('Market report', () => warmMarket()),
  warm('Personal ranking', () => warmMarket('?ranking')),
]);
