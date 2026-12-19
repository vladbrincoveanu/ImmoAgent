import { brand } from '@/lib/site';
import { McpServer, createMcpHandler, isJSONRPCNotification, isJSONRPCRequest, readRequestBody } from '@modelcontextprotocol/server';
import type { Db } from 'mongodb';
import { insightFilters, marketInsights } from '@/lib/mcp/market-insights';
import { feedbackInput, submitFeedback } from '@/lib/mcp/feedback';
import { error, privateHeaders } from '@/lib/mcp/access';
import { maxRequestBodySize, mcpAccess, retrySeconds } from '@/lib/mcp/request';
import { benchmark, comparable, compare, historyFilter, marketHistory, mcpMarket, reductions, coopSearchFilters, searchCoops, rentFilters, saleFilters, searchFilters, searchListings } from '@/lib/mcp/market';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

async function rateLimited(req: Request, retryAt: number) {
  const delay = retrySeconds(retryAt);
  const init = { status: 429, headers: { ...privateHeaders, 'Retry-After': String(delay) } };
  // The transport hasn't parsed the request yet. Use its size limit even on rejection.
  let id: string | number | null = null;
  try {
    const body = await readRequestBody(req, maxRequestBodySize);
    if (!body.tooLarge) {
      const request = JSON.parse(body.text);
      // JSON-RPC 2.0 §4.1 forbids a response object for a notification.
      if (isJSONRPCNotification(request)) return new Response(null, init);
      if (isJSONRPCRequest(request)) id = request.id;
    }
  } catch { /* An unreadable request has no usable ID. */ }
  return Response.json({ jsonrpc: '2.0', id, error: {
    code: -32029, message: 'Rate limit reached. Retry after ' + delay + ' seconds.',
    data: { retry_after_seconds: delay },
  } }, init);
}

async function report(result: Promise<object>) {
  try {
    const data = { basis: 'Vienna advertised prices. Estimates are indicative. Check sample sizes.', ...await result };
    return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  } catch {
    return { isError: true, content: [{ type: 'text' as const, text: 'Data temporarily unavailable.' }] };
  }
}

function createServer(db: Db, keyHash: string, includeDerStandard: boolean) {
  const market = mcpMarket(db, includeDerStandard);
  const server = new McpServer({ name: 'immo-scouter-vienna', title: brand, version: '1.0.0' });
  const areaInfo = ' Where a location is available, compare nearby transit, parks, pharmacies, public primary schools and playgrounds. Distances are straight-line estimates.';
  server.registerTool('search_listings', {
    description: 'Find photographed Vienna apartments for sale or check a listing_id without a district. Pass next_offset back as offset with the same filters and sort until null. By default verified entrances come first, then streets, then other approximations. Use max_ubahn_distance_m for proximity when advertised walks are missing. Set financing.ltv_pct and financing.max_cash_eur for loan, cash and monthly estimates.' + areaInfo,
    inputSchema: searchFilters, annotations,
  }, input => report(searchListings(market, input)));
  server.registerTool('compare_districts', {
    description: 'Compare Vienna purchase asking prices, EUR/m², area, estimated equity and yield, price cuts and advertised U-Bahn walks by postcode. Omit districts for all Vienna. Check sample sizes and rent assumptions. Optional financing assumes the asking price as value and cash-paid charges.',
    inputSchema: saleFilters, annotations,
  }, input => report(compare(market, input)));
  server.registerTool('benchmark_apartment', {
    description: 'Compare one asking price with apartments in the same Vienna district within 15% of its floor area.',
    inputSchema: comparable, annotations,
  }, input => report(benchmark(market, input)));
  server.registerTool('price_cuts', {
    description: 'Find the largest reductions from the previous recorded asking price among active Vienna apartments for sale. listings_with_previous_price shows the size of the comparison sample.',
    inputSchema: saleFilters, annotations,
  }, input => report(reductions(market, input)));
  server.registerTool('search_coops', {
    description: 'Find individual Vienna co-op flats with links, lowest rent first. Set source to builder for developer offers or private_transfer for tenant transfers. Use provider_url when available to visit the provider directly. It may open a shared offer list. Transfers with unknown rent appear last unless a rent cap excludes them. Filter by district, rent, upfront contribution, rooms and size. Pass next_offset back as offset with the same filters until null.' + areaInfo,
    inputSchema: coopSearchFilters, annotations,
  }, input => report(searchCoops(market, input)));
  server.registerTool('compare_coops', {
    description: 'Compare monthly rents and upfront contributions for Vienna co-op flats. Choose builder listings or private transfers.',
    inputSchema: rentFilters, annotations,
  }, input => report(compare(market, input)));
  server.registerTool('market_insights', {
    description: 'Read the Vienna Market dashboard for the whole city or one postcode. Current asking prices, monthly opening asks, price cuts, time online, and buyer timing signals for the last 12 complete months plus the month in progress.',
    inputSchema: insightFilters, annotations,
  }, input => report(marketInsights(market, input)));
  server.registerTool('district_history', {
    description: 'Monthly recorded removals, time on market and final asking prices in a Vienna district. The current month is partial. Zero records can mean missing coverage. Removal does not confirm a sale.',
    inputSchema: historyFilter, annotations,
  }, input => report(marketHistory(market, input)));
  server.registerTool('send_feedback', {
    description: `Send a private message to ${brand} about a listing, bug or feature. Only call when the user explicitly asks to send feedback. Never include chat history or API keys. Up to five distinct messages per key per UTC hour.`,
    inputSchema: feedbackInput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async input => {
    const result = await submitFeedback(db, keyHash, input);
    if (result.status !== 200) return { isError: true, content: [{ type: 'text', text: result.error }] };
    return { structuredContent: result.receipt, content: [{ type: 'text', text: `${brand} received your feedback.` }] };
  });
  return server;
}

// Stateless HTTP. Check the MCP credential on every request.
export async function POST(req: Request) {
  try {
    const access = await mcpAccess(req, 'mcp');
    if (access instanceof Response) return access;
    if ('retryAt' in access) return rateLimited(req, access.retryAt);
    const handler = createMcpHandler(() => createServer(access.db, access.keyHash, access.includeDerStandard), { maxRequestBodySize });
    const response = await handler.fetch(req);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    return error(503, 'MCP temporarily unavailable');
  }
}
