import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin, nonce, hash } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { searchOwner } from '@/lib/saved-searches';
import { acceptsBuyerMail, buyerMail } from '@/lib/buyer-mail';
import { site, brand } from '@/lib/site';
import { stopWeeklyMail } from '@/lib/user';

const request = z.union([
  z.object({ action: z.enum(['confirm', 'unsubscribe']), token: z.string().regex(/^[\w-]{43}$/) }),
  z.object({ action: z.literal('start'), id: z.string().regex(/^[a-f\d]{24}$/), email: z.string().trim().max(254).email() }),
  z.object({ action: z.literal('stop'), id: z.string().regex(/^[a-f\d]{24}$/) }),
]);

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const body = request.safeParse(await req.json().catch(() => null));
  if (!body.success) return error(400, 'Check the address or link.');
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  const searches = db.collection('saved_searches');
  const data = body.data;
  const now = new Date();
  const ok = () => Response.json({ ok: true }, { headers: privateHeaders });
  if ('token' in data) {
    const result = data.action === 'confirm'
      ? await searches.updateOne({ 'sale.confirm': hash(data.token), 'sale.expires': { $gt: now } },
        { $set: { 'sale.start': now }, $unset: { 'sale.confirm': '', 'sale.expires': '', 'sale.mail': '' } })
      : await searches.updateOne({ 'sale.stop': hash(data.token) }, { $unset: { sale: '' } });
    // The weekly email uses the same page for its unsubscribe link.
    return result.matchedCount || (data.action === 'unsubscribe' && await stopWeeklyMail(db, data.token)) ? ok() : error(410, 'This link has expired or was already used.');
  }
  const { id, changed } = await searchOwner(db, req);
  if (!id || changed) return error(403, 'Please reload your saved searches.');
  const filter = { _id: new ObjectId(data.id), user_id: id };
  if (data.action === 'stop') {
    await searches.updateOne(filter, { $unset: { sale: '' } });
    return ok();
  }
  if (!acceptsBuyerMail()) return error(503, 'Email delivery is unavailable here.');
  if (await limited(db, req, 'sale-alert', 5)) return error(429, 'Please try again later.');
  const token = nonce();
  const sale = { email: data.email, confirm: hash(token), expires: new Date(+now + 86400000),
    mail: buyerMail(data.email, 'Confirm your ' + brand + ' sale alert',
      'Confirm your saved search to get a free daily email with new homes for sale in Vienna.\n\n' +
      site + '/sale-alert#confirm/' + token + '\n\nThis link lasts 24 hours. If you did not ask for it, ignore this email.') };
  const result = await searches.updateOne({ ...filter, 'params.genossenschaft': { $ne: 'true' },
    'sale.start': { $exists: false } }, { $set: { sale } });
  return result.matchedCount ? ok() : error(409, 'Reload your saved searches.');
}
