import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { registerBuyerTools } from '@/lib/mcp/buyer-tools';
import { limited } from '@/lib/mcp/demand';
import { mcpMarket, searchListings } from '@/lib/mcp/market';
import { maxRequestBodySize } from '@/lib/mcp/request';

export const dynamic = 'force-dynamic';

// Public, stateless and read-only. No account, payment or private-source access.
export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  try {
    const db = getDb();
    if (db && await limited(db, req, 'buyer-check', 120)) return error(429, 'Please try again later.');
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'immo-wien-buyer', title: 'Immo-Wien buyer check', version: '1.0.0' });
      registerBuyerTools(server, async input => {
        if (!db) throw new Error('Unavailable');
        return searchListings(mcpMarket(db, false), input);
      });
      return server;
    }, { maxRequestBodySize });
    const response = await handler.fetch(req);
    for (const [key, value] of Object.entries(privateHeaders)) response.headers.set(key, value);
    return response;
  } catch { return error(503, 'Buyer check temporarily unavailable'); }
}
