import type { Db } from 'mongodb';
import { z } from 'zod';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import { coopBaseQuery, monthlyRent, privateCoopQuery, privateTransferRent, upfrontContribution } from '@/lib/coop-query';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { checkProviders } from './sources';

export const PRICE = 499;
export const FREE_COUNT = 3;
export const querySchema = z.strictObject({
  district: z.string().regex(/^(all|1(?:0[1-9]|1\d|2[0-3])0)$/).default('all'),
  min_rooms: z.number().int().min(2).max(30).default(2),
  max_monthly_rent_eur: z.number().positive().max(50000).multipleOf(0.01),
  max_upfront_eur: z.number().nonnegative().max(MAX_CONTRIBUTION_EUR).multipleOf(0.01),
  budget_scope: z.enum(['contribution', 'total_move_in']),
});
export type Query = z.infer<typeof querySchema>;
export const money = (cents: number | null) => cents == null ? 'Unknown' : '€' +
  (cents / 100).toLocaleString('en-GB', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
const cents = (n: number | null) => n == null ? null : Math.round(n * 100);
export const date = (d: Date) => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Vienna', dateStyle: 'medium', timeStyle: 'short',
}).format(d) + ' Vienna time';
export const criteria = (q: Query) => [
  q.district === 'all' ? 'Vienna' : 'Vienna ' + q.district, q.min_rooms + '+ rooms',
  money(cents(q.max_monthly_rent_eur)) + '/month',
  money(cents(q.max_upfront_eur)) + (q.budget_scope === 'contribution' ? ' contribution' : ' total move-in'),
].join(' · ');
export type Ad = {
  source: string; link: string; provider: string; district: string; rooms: number; area: number;
  rent: number | null; contribution: number | null;
};
export type Home = Ad & {
  unit: string; rent: number; contribution: number; deposit: number | null; extra: number | null;
  utilities: string; availableFrom: string | null;
};
export type Check = Home | 'reserved' | 'unverified' | 'failed';
export type Result = { query: Query; checked: Date; homes: Home[]; info: {
  criteria: string; confirmed_matches: number; duplicate_ads: number; reserved_ads: number;
  unverified_ads: number; unresolved_total: number; ads_within_caps: number; incomplete: boolean;
  warning: string; summary: string;
} };

export function summarize(query: Query, ads: Ad[], results: Check[], checked: Date): Result {
  const unknown = ads.filter(a => a.rent == null ||
    (a.rent <= Math.round(query.max_monthly_rent_eur * 100) && a.contribution == null)).length;
  const good = results.filter((result): result is Home => typeof result !== 'string');
  // Provider requests can finish in any order. Prefer the descriptive URL over an alias.
  const units = new Map(good.sort((a,b) => Number(b.link.includes('?')) - Number(a.link.includes('?')) ||
    a.link.localeCompare(b.link)).map(h => [h.unit, h]));
  const candidates = [...units.values()].sort((a,b) => a.rent - b.rent || a.unit.localeCompare(b.unit));
  const incomplete = results.includes('failed');
  // Neither the ad nor its contribution establishes all cash due at handover.
  const matches = query.budget_scope === 'total_move_in' ? [] : candidates;
  const reserved = results.filter(r => r === 'reserved').length;
  const unverified = results.filter(r => r === 'unverified').length;
  const notices: string[] = [];
  if (incomplete) notices.push('A provider check failed. The results are incomplete and checkout is closed.');
  if (reserved) notices.push(reserved + (reserved === 1 ? ' ad is' : ' ads are') + ' reserved.');
  for (const h of candidates) {
    if (h.extra) notices.push('At ' + money(h.rent) + '/month, check whether the ' + money(h.extra) +
      ' improvement payment is required. With the contribution that would be ' + money(h.extra + h.contribution) + ' before first rent.');
  }
  if (candidates.length && candidates.every(h => h.deposit === 0)) notices.push('No deposit is listed as due.');
  if (candidates.length) notices.push('Full move-in costs are unverified for ' + candidates.length +
    ' home' + (candidates.length === 1 ? '' : 's') + (candidates.some(h => h.extra) ?
      ', even if the improvement payment is waived.' : '.') + ' Check first rent, fees and availability.');
  if (unknown) notices.push(unknown + (unknown === 1 ? ' ad lacks' : ' ads lack') + ' a rent or contribution amount.');
  if (unverified) notices.push(unverified + (unverified === 1 ? ' ad has' : ' ads have') + ' no confirmed individual source.');
  const summary = matches.length ? matches.length + ' distinct ' + (matches.length === 1 ? 'home' : 'homes') +
    ' within the rent and contribution limits.' : 'No confirmed match for these limits.';
  return { query, checked, homes: matches,
    info: { criteria: criteria(query), confirmed_matches: matches.length, duplicate_ads: good.length - units.size,
      reserved_ads: reserved, unverified_ads: unverified, unresolved_total: candidates.length,
      ads_within_caps: results.length, incomplete, warning: notices.join(' '), summary } };
}

export async function search(db: Db, query: Query): Promise<Result> {
  const rows = await db.collection('listings').find({ $and: [
    { $or: [coopBaseQuery(), privateCoopQuery()] }, PHOTO_QUERY,
    { rooms: { $gte: query.min_rooms }, area_m2: { $gte: 1 },
      bezirk: query.district === 'all' ? /^1(?:0[1-9]|1\d|2[0-3])0$/ : query.district },
  ] }, { projection: { bezirk: 1, rooms: 1, area_m2: 1, price_total: 1, own_funds: 1, monthly_rent_eur: 1,
    coop_kind: 1, builder_url: 1, bautraeger: 1 }, maxTimeMS: 4000 }).toArray();
  const ads: Ad[] = rows.map(r => {
    const transfer = r.coop_kind === 'private_transfer';
    return { district: r.bezirk, rooms: r.rooms, area: r.area_m2, source: transfer ? 'private_transfer' : 'builder',
      link: String(r.builder_url || ''), provider: String(r.bautraeger || ''),
      rent: cents(transfer ? privateTransferRent(r) : monthlyRent(r.price_total)),
      contribution: cents(upfrontContribution(r.own_funds)) };
  });
  const eligible = ads.filter(a => a.rent != null && a.rent <= Math.round(query.max_monthly_rent_eur * 100) &&
    a.contribution != null && a.contribution <= Math.round(query.max_upfront_eur * 100));
  return summarize(query, ads, await checkProviders(eligible), new Date());
}

export function previewText({checked,info,free}: Pick<Result,'checked'|'info'> & {free:Home[]}) {
  return [info.criteria, info.summary, info.duplicate_ads ? info.duplicate_ads + ' duplicate ad(s) removed.' : '',
    info.warning, free.length ? comparison(checked,free) : 'Immo-Wien · ' + date(checked)].filter(Boolean).join('\n');
}

export function comparison(checked: Date, homes: Home[]) {
  return ['Immo-Wien · Checked ' + date(checked) + '. Confirm availability and all move-in costs.',
    ...homes.map(h => [h.provider, h.district + ' Wien', h.rooms + ' rooms', h.area + ' m²', money(h.rent) + '/month',
      'Contribution ' + money(h.contribution), 'Deposit ' + money(h.deposit), 'Improvements ' + money(h.extra),
      h.extra ? 'Check whether mandatory. Both upfront items would total ' + money(h.contribution + h.extra) + '.' : '',
      h.availableFrom && 'Advertised start ' + h.availableFrom, h.utilities, h.link].filter(Boolean).join(' · '))].join('\n\n');
}
