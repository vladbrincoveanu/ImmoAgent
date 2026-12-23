import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/mongodb';
import { adminMarker } from '@/lib/user';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { loginAvailable } from '@/lib/operator';
import { googleAccess } from '@/lib/search-console-auth';
import { listingPath } from '@/lib/search-entry';
import { periods, readSelection, type Selection } from '@/lib/search-report';
import { site } from '@/lib/site';

export const dynamic = 'force-dynamic';

const rowLimit = 100;
const response = z.object({
  rows: z.array(z.object({
    keys: z.tuple([z.string().min(1)]), clicks: z.number().nonnegative(), impressions: z.number().nonnegative(),
    ctr: z.number().min(0).max(1), position: z.number().nonnegative(),
  })).max(rowLimit).default([]),
});
const json = (body: object) => Response.json(body, { headers: privateHeaders });
const canonical = '^' + site.replaceAll('.', '\\.') + '/';
const german = canonical + 'de(/|[?]|$)';
// Eight or more words. Google must filter these: they rarely reach the top 100 by clicks.
const longQuery = { dimension: 'query', operator: 'includingRegex', expression: '^(\\S+\\s+){7,}\\S+$' };

function pageFilters({ page, lang }: Selection, domain: boolean) {
  const filter = (operator: string, expression: string) => ({ dimension: 'page', operator, expression });
  if (page === listingPath) return [filter('includingRegex', canonical + 'dashboard/listings/[a-fA-F0-9]{24}($|[?])')];
  if (page) return [filter('equals', site + page)];
  if (lang === 'DE') return [filter('includingRegex', german)];
  // A domain property can also include other hosts and protocols.
  const filters = domain ? [filter('includingRegex', canonical)] : [];
  if (lang === 'EN') filters.push(filter('excludingRegex', german));
  return filters;
}

function dates(selection: Selection, now: Date) {
  // Compare the same calendar labels as the Vienna report. Google's dates
  // start later, so never request a day that hasn't begun there yet.
  const today = (timeZone: string) => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
  const anchor = Date.parse(today('Europe/Vienna'));
  const day = (offset: number) => new Date(anchor - offset * 86_400_000).toISOString().slice(0, 10);
  const { from, to } = periods[Number(selection.period)];
  const pacific = today('America/Los_Angeles');
  return { startDate: day(to), endDate: day(from) > pacific ? pacific : day(from) };
}

async function query(token: string, selection: Selection, long: boolean) {
  const range = dates(selection, new Date());
  if (range.startDate > range.endDate) return json({ status: 'pending' });
  const signal = AbortSignal.timeout(8000);
  // Only try the domain property when this account lacks URL-prefix access.
  for (const domain of [false, true]) {
    const property = domain ? 'sc-domain:' + new URL(site).hostname : site + '/';
    const filters = [...pageFilters(selection, domain), ...(long ? [longQuery] : [])];
    const url = 'https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(property) + '/searchAnalytics/query';
    const res = await fetch(url, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...range, type: 'web', dimensions: ['query'], dataState: 'all', rowLimit,
        dimensionFilterGroups: filters.length ? [{ groupType: 'and', filters }] : undefined,
      }),
    });
    if (res.status === 401) return json({ status: 'expired' });
    if (res.status === 429) return json({ status: 'limited' });
    if (res.status === 403) {
      const body = await res.json().catch(() => null);
      const reason = body?.error?.errors?.[0]?.reason;
      if (reason === 'accessNotConfigured' || body?.error?.details?.some((d: { reason: string }) => d.reason === 'SERVICE_DISABLED')) {
        return json({ status: 'disabled' });
      }
      if (/quota|rateLimit/i.test(reason)) return json({ status: 'limited' });
      continue;
    }
    if (!res.ok) return error(502, 'Search Console unavailable');
    const { rows } = response.parse(await res.json());
    return json({ status: 'ready', ...range, rows: rows.map(({ keys, ...metrics }) => ({ query: keys[0], ...metrics })) });
  }
  return json({ status: 'denied' });
}

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const marker = await adminMarker(db, req.cookies);
  if (!marker || marker !== req.headers.get('X-Immo-Profile')) return error(403, 'Admin access required');
  const selection = readSelection(req.nextUrl.searchParams);
  if (!selection) return error(400, 'Invalid filters');
  if (!loginAvailable(req.headers.get('host'))) return json({ status: 'unconfigured' });
  const token = googleAccess(req, marker);
  if (!token) return json({ status: 'connect' });
  if (await limited(db, req, 'search-console', 120)) return json({ status: 'limited' });
  try {
    return await query(token, selection, req.nextUrl.searchParams.get('long') === '1');
  } catch {
    // Do not log Google response bodies, authorization headers or query text.
    return error(502, 'Search Console unavailable');
  }
}
