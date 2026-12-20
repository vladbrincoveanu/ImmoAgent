import type { McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { compareCharges, comparisonInput, documentRequest, screenInput, screenPurchase } from '../buyer-check';
import { site } from '../site';
import { searchFilters } from './market';

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export async function report(result: Promise<object>) {
  try {
    const data = { basis: 'Vienna advertised prices. Estimates are indicative. Check sample sizes.', ...await result };
    return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  } catch {
    return { isError: true, content: [{ type: 'text' as const, text: 'Data temporarily unavailable.' }] };
  }
}

export function registerBuyerTools(server: McpServer, search: (f: z.infer<typeof searchFilters>) => Promise<object>) {
  server.registerTool('search_listings', {
    description: 'Find photographed Vienna apartments for sale. Search a listing_id for recorded asks and monthly components. Open-ended tenancies and leased land are excluded unless explicitly included. Always show occupancy and package uncertainty. Never infer vacancy. Use next_offset with the same filters and sort. Default order is verified entrances, streets, then other approximations. Use max_ubahn_distance_m for proximity. Set financing.ltv_pct and financing.max_cash_eur for loan, cash and monthly estimates. Distances are straight-line estimates.',
    inputSchema: searchFilters, annotations,
  }, input => report(search(input).then(data => ({ ...data, charge_eur: 0 }))));
  server.registerTool('screen_purchase', {
    description: 'Free check of manually transcribed prices in whole euros. Cite the source, section and observation date. Add only explicit additional required amounts. Use unclear when unsure. No uploads, personal data or seller contact details. Does not fetch or verify documents.',
    inputSchema: screenInput, annotations,
  }, input => report(Promise.resolve({ ...screenPurchase(input), document_request_de: documentRequest, buyer_check: site + '/buyer-check' })));
  server.registerTool('compare_monthly_charges', {
    description: 'Compare transcribed gross totals in euro cents for the same unit, month and inclusions. Keep both page citations. Use only anonymous references. Never submit documents or personal information.',
    inputSchema: comparisonInput, annotations,
  }, input => report(Promise.resolve(compareCharges(input))));
}
