import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { error, sameOrigin } from '@/lib/mcp/access';
import { maxRequestBodySize } from '@/lib/mcp/request';
import { coopSearchFilters } from '@/lib/mcp/search-input';
import { brand } from '@/lib/site';

// This server has no database handle, credentials, or live tool registrations.
// Use the Pro input schema so the same example works after switching endpoints.
const samples = [
  { source: 'builder', district: '1020', rooms: 3, area_m2: 74, monthly_rent_eur: 845, contribution_eur: 7600, ubahn_walk_minutes: 8 },
  { source: 'builder', district: '1020', rooms: 3, area_m2: 66, monthly_rent_eur: 950, contribution_eur: 0, ubahn_walk_minutes: 5 },
  { source: 'builder', district: '1020', rooms: 4, area_m2: 83, monthly_rent_eur: 957, contribution_eur: 12000, ubahn_walk_minutes: 12 },
  { source: 'private_transfer', district: '1220', rooms: 2, area_m2: 54, monthly_rent_eur: 715, contribution_eur: 4800, ubahn_walk_minutes: 6 },
];

const demo = createMcpHandler(() => {
  const server = new McpServer({ name: 'immo-wien-demo', title: brand + ' demo', version: '1.0.0' });
  server.registerTool('search_coops', {
    description: 'Try Vienna co-op search on fictional flats. Use builder in 1020 or private_transfer in 1220. Always identify results as samples.',
    inputSchema: coopSearchFilters,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async f => {
    const matches = samples.filter(row => row.source === f.source && (!f.districts || f.districts.includes(row.district))
      && row.rooms >= (f.min_rooms ?? 0) && row.area_m2 >= (f.min_area_m2 ?? 0)
      && row.monthly_rent_eur <= (f.max_monthly_rent_eur ?? Infinity)
      && row.contribution_eur <= (f.max_contribution_eur ?? Infinity)
      && row.ubahn_walk_minutes <= (f.max_ubahn_walk_minutes ?? Infinity));
    const next = f.offset + f.limit;
    const data = {
      sample: true, basis: 'Fictional demo flats only. No live offers or applications.',
      source: f.source, matched_listings: matches.length, offset: f.offset,
      next_offset: next < matches.length ? next : null, listings: matches.slice(f.offset, next),
    };
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  });
  return server;
}, { maxRequestBodySize });

export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  return demo.fetch(req);
}
