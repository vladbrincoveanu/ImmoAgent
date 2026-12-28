import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { compareCharges, comparisonInput, documentRequest, screenInput, screenPurchase } from '../buyer-check';
import { RankingPending } from '../ranking-pending';
import { site } from '../site';
import { insightFilters, marketInsights } from './market-insights';
import {
  benchmark, comparable, compare, historyFilter, marketHistory, type MarketScope,
  reductions, saleFilters, searchFilters, searchListings,
} from './market';

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const unavailable = (text = 'Data temporarily unavailable.') => ({
  isError: true, content: [{ type: 'text' as const, text }],
});

export async function report(result: Promise<object>): Promise<CallToolResult> {
  // A stalled read ignores its abort signal, so bound the caller's wait as well.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<null>(resolve => { timer = setTimeout(resolve, 20_000, null); });
  try {
    const found = await Promise.race([result, slow]);
    if (!found) return unavailable('This is taking too long. Try again, or choose one or two districts.');
    const data = { basis: 'Vienna advertised prices. Estimates are indicative. Check sample sizes.', ...found };
    return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  } catch (error) {
    return unavailable(error instanceof RankingPending ? error.message : undefined);
  } finally { clearTimeout(timer); }
}

export type BuyerQuery = (market: MarketScope) => Promise<object>;

// Only live data goes through the trial meter. The two calculators use caller-supplied figures.
export function registerBuyerTools(server: McpServer, query: (read: BuyerQuery) => Promise<CallToolResult>) {
  server.registerTool('search_listings', {
    description: 'Find photographed Vienna apartments for sale. Search a listing_id for recorded asks and monthly components. Open-ended tenancies and leased land are excluded unless explicitly included. Always show occupancy and package uncertainty. Never infer vacancy. Use next_offset with the same filters and sort. Default order is verified entrances, streets, then other approximations, or lowest price when there are too many matches to rank. Check the returned sort. Use max_ubahn_distance_m for proximity. Set financing.ltv_pct and financing.max_cash_eur for loan, cash and monthly estimates. Distances are straight-line estimates.',
    inputSchema: searchFilters, annotations,
  }, input => query(async market => ({ ...await searchListings(market, input), charge_eur: 0 })));
  server.registerTool('compare_districts', {
    description: 'Compare Vienna purchase asking prices, EUR/m², area, estimated equity and yield, price cuts and advertised U-Bahn walks by postcode. Omit districts for all Vienna. Check sample sizes and rent assumptions. Default exclusions cover open-ended tenancies and leased land. Optional financing assumes the purchase package as value and cash-paid charges.',
    inputSchema: saleFilters, annotations,
  }, input => query(market => compare(market, input)));
  server.registerTool('benchmark_apartment', {
    description: 'Compare one asking price with apartments in the same Vienna district within 15% of its floor area.',
    inputSchema: comparable, annotations,
  }, input => query(market => benchmark(market, input)));
  server.registerTool('price_cuts', {
    description: 'Find the largest reductions from the previous recorded asking price among active Vienna apartments for sale. listings_with_previous_price shows the size of the comparison sample.',
    inputSchema: saleFilters, annotations,
  }, input => query(market => reductions(market, input)));
  server.registerTool('market_insights', {
    description: 'Read the Vienna Market dashboard for the whole city or one postcode. Current asking prices, monthly opening asks, price cuts, time online, and buyer timing signals for the last 12 complete months plus the month in progress.',
    inputSchema: insightFilters, annotations,
  }, input => query(market => marketInsights(market, input)));
  server.registerTool('district_history', {
    description: 'Monthly recorded removals, time on market and final asking prices in a Vienna district. The current month is partial. Zero records can mean missing coverage. Removal does not confirm a sale.',
    inputSchema: historyFilter, annotations,
  }, input => query(market => marketHistory(market, input)));
  server.registerTool('screen_purchase', {
    description: 'Free check of manually transcribed prices in whole euros. Cite the source, section and observation date. Add only explicit additional required amounts. Use unclear when unsure. No uploads, personal data or seller contact details. Does not fetch or verify documents.',
    inputSchema: screenInput, annotations,
  }, input => report(Promise.resolve({ ...screenPurchase(input), document_request_de: documentRequest, buyer_check: site + '/buyer-check' })));
  server.registerTool('compare_monthly_charges', {
    description: 'Compare transcribed gross totals in euro cents for the same unit, month and inclusions. Keep both page citations. Use only anonymous references. Never submit documents or personal information.',
    inputSchema: comparisonInput, annotations,
  }, input => report(Promise.resolve(compareCharges(input))));
}
