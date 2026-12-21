import { createMcpHandler, type McpServer } from '@modelcontextprotocol/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from './access';
import { limited } from './demand';
import { mcpMarket, type MarketScope } from './market';
import { maxRequestBodySize } from './request';

// Public servers ignore credentials. Only the authenticated endpoint can grant
// access to restricted sources. Discovery and offline tools still work without a DB.
export async function publicMcp(req: Request, action: string, createServer: (market: MarketScope | null) => McpServer) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  try {
    const db = getDb();
    if (db && await limited(db, req, action, 120)) return error(429, 'Please try again later.');
    const market = db && mcpMarket(db, false);
    const handler = createMcpHandler(() => createServer(market), { maxRequestBodySize });
    const response = await handler.fetch(req);
    for (const [key, value] of Object.entries(privateHeaders)) response.headers.set(key, value);
    return response;
  } catch { return error(503, 'MCP temporarily unavailable'); }
}
