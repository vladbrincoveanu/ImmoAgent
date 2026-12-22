import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from './access';
import { limited } from './demand';
import { registerBuyerTools } from './buyer-tools';
import { trialQuery } from './trial';
import { brand, freeMcpQueries } from '@/lib/site';
import { maxRequestBodySize } from './request';
import { assistant, countUsage } from './usage';

// Public servers ignore credentials. Only the authenticated endpoint can grant
// access to restricted sources. Discovery and offline tools still work without a DB.
export async function publicMcp(req: Request, name: string) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  try {
    const db = getDb();
    if (db && await limited(db, req, 'buyer-check', 120)) return error(429, 'Please try again later.');
    if (db) await countUsage(db, `mcp.${assistant(req.headers)}.requests`);
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name, title: brand + ' apartment buyer trial', version: '3.0.0' }, {
        instructions: 'Search Vienna apartments for sale. Each live data query, including another page, uses one of ' +
          freeMcpQueries + ' free queries per network address. Report trial.remaining. Ask before fetching additional pages. ' +
          'The two calculators are free. If payment is required, show the upgrade link and stop.',
      });
      registerBuyerTools(server, read => trialQuery(db, req.headers, read));
      return server;
    }, { maxRequestBodySize });
    const response = await handler.fetch(req);
    for (const [key, value] of Object.entries(privateHeaders)) response.headers.set(key, value);
    return response;
  } catch { return error(503, 'MCP temporarily unavailable'); }
}
