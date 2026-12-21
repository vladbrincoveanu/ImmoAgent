import { registerBuyerTools, report } from '@/lib/mcp/buyer-tools';
import { brand } from '@/lib/site';
import { McpServer, createMcpHandler, isJSONRPCNotification, isJSONRPCRequest, readRequestBody } from '@modelcontextprotocol/server';
import type { Db } from 'mongodb';
import { feedbackInput, submitFeedback } from '@/lib/mcp/feedback';
import { error, privateHeaders } from '@/lib/mcp/access';
import { maxRequestBodySize, mcpAccess, retrySeconds } from '@/lib/mcp/request';
import { compare, coopSearchFilters, mcpMarket, rentFilters, searchCoops } from '@/lib/mcp/market';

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

function createServer(db: Db, keyHash: string, includeDerStandard: boolean) {
  const market = mcpMarket(db, includeDerStandard);
  const server = new McpServer({ name: 'immo-scouter-vienna', title: brand, version: '1.0.0' });
  const areaInfo = ' Where a location is available, compare nearby transit, parks, pharmacies, public primary schools and playgrounds. Distances are straight-line estimates.';
  registerBuyerTools(server, read => report(read(market)));
  server.registerTool('search_coops', {
    description: 'Find individual Vienna co-op flats with links, lowest rent first. Set source to builder for developer offers or private_transfer for tenant transfers. Use provider_url when available to visit the provider directly. It may open a shared offer list. Transfers with unknown rent appear last unless a rent cap excludes them. Filter by district, rent, upfront contribution, rooms and size. Pass next_offset back as offset with the same filters until null.' + areaInfo,
    inputSchema: coopSearchFilters, annotations,
  }, input => report(searchCoops(market, input)));
  server.registerTool('compare_coops', {
    description: 'Compare monthly rents and upfront contributions for Vienna co-op flats. Choose builder listings or private transfers.',
    inputSchema: rentFilters, annotations,
  }, input => report(compare(market, input)));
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
