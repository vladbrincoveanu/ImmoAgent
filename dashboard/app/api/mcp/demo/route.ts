import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { FREE_MCP_RESULTS } from '@/lib/coop-limits';
import { report } from '@/lib/mcp/buyer-tools';
import { coopSearchFilters, type MarketScope, searchCoops } from '@/lib/mcp/market';
import { publicMcp } from '@/lib/mcp/public';
import { brand } from '@/lib/site';

export const dynamic = 'force-dynamic';

const previewFilters = coopSearchFilters.extend({
  offset: z.literal(0).default(0),
  limit: z.number().int().min(1).max(FREE_MCP_RESULTS).default(FREE_MCP_RESULTS),
});

async function preview(market: MarketScope | null, input: z.infer<typeof previewFilters>) {
  if (!market) throw new Error('Unavailable');
  const data = await searchCoops(market, input);
  return { ...data, next_offset: null, charge_eur: 0, preview_limit: FREE_MCP_RESULTS };
}

export async function POST(req: Request) {
  return publicMcp(req, 'mcp-demo', market => {
    const server = new McpServer({ name: 'immo-wien-demo', title: brand + ' free co-op search', version: '2.0.0' });
    server.registerTool('search_coops', {
      description: 'Search current Vienna co-ops for free. Returns up to ' + FREE_MCP_RESULTS +
        ' matches with the lowest rents and listing links. No pagination. Choose builder for provider offers or private_transfer for tenant transfers. A missing rent or contribution is unknown.',
      inputSchema: previewFilters,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, input => report(preview(market, input)));
    return server;
  });
}
