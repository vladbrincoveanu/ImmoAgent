import { McpServer } from '@modelcontextprotocol/server';
import { registerBuyerTools } from '@/lib/mcp/buyer-tools';
import { searchListings } from '@/lib/mcp/market';
import { publicMcp } from '@/lib/mcp/public';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return publicMcp(req, 'buyer-check', market => {
    const server = new McpServer({ name: 'immo-wien-buyer', title: 'Immo-Wien buyer check', version: '1.0.0' });
    registerBuyerTools(server, async input => {
      if (!market) throw new Error('Unavailable');
      return searchListings(market, input);
    });
    return server;
  });
}
