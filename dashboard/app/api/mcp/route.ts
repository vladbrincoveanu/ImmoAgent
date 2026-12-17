import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { Db } from 'mongodb';
import { feedbackInput, sendFeedback } from '@/lib/mcp/feedback';
import { getDb } from '@/lib/mongodb';
import { authorize, bearer, error, sameOrigin } from '@/lib/mcp/access';
import { benchmark, comparable, compare, historyFilter, marketHistory, reductions, coopSearchFilters, searchCoops, rentFilters, saleFilters, searchFilters, searchListings } from '@/lib/mcp/market';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

async function report(result: Promise<object>) {
  try {
    const data = { basis: 'Vienna advertised prices. Estimates are indicative. Check sample sizes.', ...await result };
    return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text' as const,
      text: e instanceof RangeError ? 'Try a narrower area, budget or time period.' : 'Data temporarily unavailable.' }] };
  }
}

function createServer(db: Db, keyHash: string) {
  const server = new McpServer({ name: 'immo-scouter-vienna', version: '1.0.0' });
  const areaInfo = ' Where a location is available, compare nearby transit, parks, pharmacies, public primary schools and playgrounds. Distances are straight-line estimates.';
  server.registerTool('search_listings', {
    description: 'Find current Vienna apartments for sale with photos and links, or check a listing ID. Verified entrances first, then street matches, then other approximations. Use verified_only for coordinates. Set financing.ltv_pct and financing.max_cash_eur for loan, cash and monthly estimates.' + areaInfo,
    inputSchema: searchFilters, annotations,
  }, input => report(searchListings(db, input)));
  server.registerTool('compare_districts', {
    description: 'Compare Vienna purchase asking prices, EUR/m², area, estimated equity and yield, price cuts and U-Bahn walks by postcode. Quartiles include sample sizes. Optional financing assumes the asking price as value and cash-paid charges.',
    inputSchema: saleFilters, annotations,
  }, input => report(compare(db, input)));
  server.registerTool('benchmark_apartment', {
    description: 'Compare one asking price with apartments in the same Vienna district within 15% of its floor area.',
    inputSchema: comparable, annotations,
  }, input => report(benchmark(db, input)));
  server.registerTool('price_cuts', {
    description: 'Find the largest reductions from the previous recorded asking price among active Vienna apartments for sale.',
    inputSchema: saleFilters, annotations,
  }, input => report(reductions(db, input)));
  server.registerTool('search_coops', {
    description: 'Find individual Vienna co-op flats with links, lowest rent first. Set source to builder for developer offers or private_transfer for tenant transfers. Filter by district, rent, upfront contribution, rooms and size.' + areaInfo,
    inputSchema: coopSearchFilters, annotations,
  }, input => report(searchCoops(db, input)));
  server.registerTool('compare_coops', {
    description: 'Compare monthly rents and upfront contributions for Vienna co-op flats. Choose builder listings or private transfers.',
    inputSchema: rentFilters, annotations,
  }, input => report(compare(db, input)));
  server.registerTool('district_history', {
    description: 'Monthly counts, time on market and final asking prices for ads marked taken in a Vienna district. Removal does not confirm a sale.',
    inputSchema: historyFilter, annotations,
  }, input => report(marketHistory(db, input)));
  server.registerTool('send_feedback', {
    description: 'Send a private message to ImmoScouter about a listing, bug or feature. Only call when the user explicitly asks to send feedback. Never include chat history or API keys.',
    inputSchema: feedbackInput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, input => sendFeedback(db, keyHash, input));
  return server;
}

// Stateless HTTP. Check the MCP credential on every request.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const key = bearer(req);
  if (!key) return error(401, 'MCP access key required');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  try {
    const status = await authorize(db, key);
    if (status !== 200) return error(status, status === 429 ? 'Retry next minute' : 'Invalid or expired key');
    const handler = createMcpHandler(() => createServer(db, key.key_hash), { maxRequestBodySize: 16384 });
    const response = await handler.fetch(req);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    return error(503, 'MCP temporarily unavailable');
  }
}
