import { z } from 'zod';
import names from '@/data/graetzl.json';

const level = z.literal([0, 4, 8, 12, 15]);
export const areaPreferences = z.object({
  districts: z.record(z.string().regex(/^1(0[1-9]|1\d|2[0-3])0$/), level).optional(),
  graetzl: z.record(z.string().refine(id => Object.hasOwn(names, id)), level).optional(),
});

export const rankingPreferences = areaPreferences.extend({
  addresses: z.record(z.string().regex(/^[a-f0-9]{24}$/), z.string().trim().min(1).max(180)).optional(),
});
