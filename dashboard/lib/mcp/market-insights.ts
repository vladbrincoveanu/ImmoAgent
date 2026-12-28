import { z } from 'zod';
import { buyingSignals, fullMarketMonths, type MarketReport } from '@/lib/market-history';
import { dashboardMarketJson } from '@/lib/market-report';
import { district, type MarketScope } from './market';

export const insightFilters = z.strictObject({
  district: district.optional().describe('Vienna postcode. Omit for all Vienna.'),
  size: z.enum(['all', 'small', 'medium', 'large']).default('all')
    .describe('Floor area in m². Small is under 50, medium is 50 to under 80, large is 80 or more.'),
});

export async function marketInsights({ db }: MarketScope, { district, size }: z.infer<typeof insightFilters>) {
  // Sale ads already leave out the sources that tools may not use, so share the dashboard's report
  // instead of reading every ad again.
  const report: MarketReport = JSON.parse(await dashboardMarketJson(db, district ?? null, size));
  const months = report.months.slice(-13);
  const signals = buyingSignals(fullMarketMonths(report.months));
  // Keep the tool bounded and free of ad text, seller names and individual records.
  return {
    district: district ?? null, size, as_of: new Date(report.asOf).toISOString(), tracked: report.tracked, active: report.active,
    median_asking_eur_per_m2: report.liveAsk, active_below_opening: report.lower,
    active_with_opening_price: report.knownOpening, checked_last_24h: report.checked,
    months: months.map(m => ({
      month: m.month, partial: m.month === report.current || m.partial, new_ads: m.added, relisted: m.relisted,
      recorded_during_catch_up: m.backlogIn + m.backlogOut,
      median_opening_eur_per_m2: m.ask, priced: m.priced, offline: m.offline,
      median_days_online: m.days, timed: m.timed, marked_sold: m.sold,
      median_days_to_sold: m.soldDays, timed_sold: m.soldTimed,
      price_cuts: m.reduced, paired_prices: m.paired, price_cut_pct: m.reducedPct,
    })),
    full_month_signals: {
      lowest_opening_eur_per_m2: signals.ask?.month ?? null, most_new_ads: signals.added?.month ?? null,
      longest_time_online: signals.days?.month ?? null, highest_price_cut_share: signals.reducedPct?.month ?? null,
    },
    note: 'Vienna calendar months. Price cuts compare final and opening asks for ended ads. Removal does not confirm sale. Ads recorded during catch-up, after a pause in scans or when a portal was first read, are left out of new_ads, offline and days online. A partial month is in progress or had incomplete tracking, so its counts and days are not comparable.',
  };
}
