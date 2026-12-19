import { createHmac } from 'node:crypto';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { offerActions, type OfferDay } from '@/lib/offer';
import { monthlyEuro } from '@/lib/site';
import { campaign, limitCounters, temporaryKey } from './demand';

export const offerEvent = campaign.extend({ action: z.enum(offerActions), event: z.enum(['view', 'click']) });

const vienna = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const oneDay = 86_400_000;
const daily = (db: Db) => db.collection<{ _id: string } & Partial<OfferDay>>('mcp_offer_days');

export async function recordOffer(db: Db, address: string, agent: string, data: z.infer<typeof offerEvent>, now = new Date()) {
  const day = vienna.format(now);
  // Midnight UTC is always after the end of the Vienna calendar day.
  const expires = new Date(Date.parse(day) + oneDay);
  const markers = await limitCounters(db);
  const key = await temporaryKey(db, 'offer-key/' + day, expires);
  if (!key) throw new Error('Offer counter unavailable');
  const digest = createHmac('sha256', key).update(address + '\n' + agent).digest('hex');
  const id = monthlyEuro + '/' + day;
  const fields = ['all.viewers', data.action + '.viewers'];
  // A click can arrive before the view request, including on immediate navigation.
  if (data.event === 'click') fields.push('all.clickers', data.action + '.clickers');

  // Claim each field once and update the anonymous daily totals in the same commit.
  await db.client.withSession(session => session.withTransaction(async () => {
    const previous = await markers.findOneAndUpdate({ _id: 'offer/' + id + '/' + digest }, {
      $setOnInsert: { expires }, $addToSet: { receipts: { $each: fields } },
    }, { session, upsert: true, returnDocument: 'before' });
    const fresh = fields.filter(f => !previous?.receipts?.includes(f));
    if (!fresh.length) return;
    await daily(db).updateOne({ _id: id }, {
      $setOnInsert: { day }, $inc: Object.fromEntries(fresh.map(field => [field, 1])),
    }, { session, upsert: true });
  }, { maxCommitTimeMS: 3000 }));
}

export async function offerReport(db: Db, now = new Date()) {
  const today = vienna.format(now);
  const start = Date.parse(today);
  const days = await daily(db).find({
    _id: { $gte: monthlyEuro + '/' + new Date(start - 29 * oneDay).toISOString().slice(0, 10), $lte: monthlyEuro + '/' + today },
  }, { projection: { _id: 0 } }).toArray();
  return [1, 7, 30].map(period => {
    const recent = days.filter(d => d.day && start - Date.parse(d.day) < period * oneDay);
    const rows = (['all', ...offerActions] as const).map(action => ({
      action,
      viewers: recent.reduce((sum, d) => sum + (d[action]?.viewers ?? 0), 0),
      clickers: recent.reduce((sum, d) => sum + (d[action]?.clickers ?? 0), 0),
    }));
    return { period, rows };
  });
}
