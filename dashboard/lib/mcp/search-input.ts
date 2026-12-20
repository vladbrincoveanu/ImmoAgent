import { z } from 'zod';
import { DISTRICT_CENTROIDS } from '@/lib/district-centroids';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';

export const district = z.enum(Object.keys(DISTRICT_CENTROIDS) as [string, ...string[]]);
export const filters = {
  districts: z.array(district).min(1).max(23).optional().describe('Vienna postcodes, e.g. 1020 and 1030'),
  min_area_m2: z.number().positive().max(2000).optional(),
  min_rooms: z.number().positive().max(30).optional(),
  max_ubahn_walk_minutes: z.number().min(0).max(120).optional()
    .describe('Require an explicit walking time in the ad. Ads without a reported walk are excluded.'),
};
export const pagination = {
  offset: z.number().int().min(0).default(0).describe('Zero-based offset. Continue with next_offset and the same filters and sort.'),
  limit: z.number().int().min(1).max(25).default(10),
};
export const rentFilters = z.strictObject({
  ...filters, max_monthly_rent_eur: z.number().positive().max(50_000).optional(),
  source: z.enum(['builder', 'private_transfer']).default('builder'),
});
export const coopSearchFilters = rentFilters.extend({
  max_contribution_eur: z.number().min(0).max(MAX_CONTRIBUTION_EUR).optional()
    .describe('Require a current upfront contribution at or below this amount. Excludes estimates, ranges and past payments.'),
  ...pagination,
});
