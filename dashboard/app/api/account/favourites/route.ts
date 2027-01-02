import { NextRequest, NextResponse } from 'next/server';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { detailKeys, energyClasses, favouriteLimit, isAdUrl, isEmpty, sources, stepKinds, stepLimit, type DetailSource, type Track } from '@/lib/favourites';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { getDb, ObjectId } from '@/lib/mongodb';
import { accountRequest, accounts, currentAccount, favouriteState, profileMarker, sessionFilter, type Account } from '@/lib/user';

const homeId = z.string().regex(/^(?:[a-f0-9]{24}|https:\/\/\S{1,500})$/);
const day = z.iso.date();
const euro = z.number().positive().max(1e9);
const detail = <T extends z.ZodType>(value: T) => z.strictObject({
  value, source: z.enum(Object.keys(sources) as [DetailSource, ...DetailSource[]]), ref: z.string().trim().min(1).max(40).optional(), on: day,
}).optional();
const values = {
  address: detail(z.string().trim().min(1).max(180)), price: detail(euro), energy_class: detail(z.enum(energyClasses)),
  heating: detail(z.number().positive().max(2000)), area: detail(z.number().positive().max(100000)), monthly: detail(euro),
} satisfies Record<typeof detailKeys[number], unknown>;
const step = z.strictObject({ key: z.string().regex(/^\w{1,20}$/), kind: z.enum(stepKinds), on: day, at: day, amount: euro.optional() });
const track = z.strictObject({ steps: z.array(step).max(stepLimit), details: z.strictObject(values) });
const change = z.union([
  z.strictObject({ add: z.array(z.strictObject({ id: homeId, since: z.number().positive().optional(), track: track.optional() })).min(1).max(favouriteLimit) }),
  z.strictObject({ remove: homeId }),
  z.strictObject({ id: homeId, muted: z.boolean() }),
  z.strictObject({ id: homeId, step }),
  z.strictObject({ id: homeId, undo: step.shape.key }),
  z.strictObject({ id: homeId, fact: z.enum(detailKeys), detail: z.unknown() }),
  z.strictObject({ emails: z.boolean() }),
]);

/** The current ask of every ad we know. The mail job compares the same field. */
async function asks(db: Db, ids: string[]) {
  const urls = ids.filter(isAdUrl);
  const find = (name: string) => urls.length ? db.collection<{ _id: string; price_total?: number }>(name)
    .find({ _id: { $in: urls } }, { projection: { price_total: 1 } }).toArray() : [];
  const rows = await Promise.all([
    db.collection('listings').find({ _id: { $in: ids.filter(id => !isAdUrl(id)).map(id => new ObjectId(id)) } },
      { projection: { price_total: 1 } }).toArray(),
    find('umland_homes'), find('vienna_houses'),
  ]);
  return new Map(rows.flat().map(row => [String(row._id), (row.price_total ?? null) as number | null]));
}

/** What the buyer recorded about each home. Pages without these records never load them. */
export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const active = sessionFilter(req.cookies);
  if (!active || req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) return error(409, 'Account changed.');
  const account = await accounts(db).findOne(active, { projection: { tracking: 1 } });
  if (!account) return error(409, 'Account changed.');
  return NextResponse.json(Object.fromEntries((account.tracking ?? []).map(({ id, steps, details }) => [id, { steps, details }])),
    { headers: privateHeaders });
}

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(400, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const parsed = change.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Invalid change.');
  const active = sessionFilter(req.cookies);
  const account = active && await currentAccount(db, req.cookies);
  if (!account || req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) return error(409, 'Account changed.');
  const owner = { _id: account._id, ...active };
  const users = accounts(db);
  const body = parsed.data;

  if ('add' in body) {
    const known = await asks(db, body.add.map(home => home.id));
    const now = Date.now();
    const homes = [...new Map(body.add.map(home => [home.id, home])).values()].filter(home => known.has(home.id));
    if (!homes.length) return error(404, 'This listing is no longer available.');
    const added = homes.map(({ id, since = now }) => ({ id, price: known.get(id)!, since: new Date(Math.min(since, now)) }));
    const tracking = homes.flatMap(({ id, track }) => track && !isEmpty(track as Track) ? [{ id, ...track }] : []);
    // One update, so two tabs can neither save a home twice nor pass the limit.
    const merged = (field: string, rows: object[], known: object = { $ifNull: ['$' + field, []] }) => ({ $concatArrays: [known, { $filter: {
      input: { $literal: rows }, cond: { $not: { $in: ['$$this.id', { $ifNull: [`$${field}.id`, []] }] } } } }] });
    // A home can be on the device and in the account, each with its own records. Keep both, and the account's fact where they differ.
    const joined = { $map: { input: { $ifNull: ['$tracking', []] }, as: 'mine', in: { $let: {
      vars: { other: { $first: { $filter: { input: { $literal: tracking }, cond: { $eq: ['$$this.id', '$$mine.id'] } } } } },
      in: { $cond: ['$$other', { id: '$$mine.id', details: { $mergeObjects: ['$$other.details', '$$mine.details'] },
        steps: { $slice: [{ $concatArrays: ['$$mine.steps', { $filter: { input: '$$other.steps',
          cond: { $not: { $in: ['$$this.key', '$$mine.steps.key'] } } } }] }, -stepLimit] } }, '$$mine'] } } } } };
    await users.updateOne(owner, [
      { $set: { favourites: { $slice: [merged('favourites', added), favouriteLimit] }, tracking: merged('tracking', tracking, joined) } },
      { $set: { tracking: { $filter: { input: '$tracking', cond: { $in: ['$$this.id', '$favourites.id'] } } } } },
    ]);
  } else if ('remove' in body) {
    await users.updateOne(owner, { $pull: { favourites: { id: body.remove }, tracking: { id: body.remove } } });
  } else if ('muted' in body) {
    // No price means: start from the next one the mail job sees, and never mail a change from before.
    await users.updateOne({ ...owner, 'favourites.id': body.id }, body.muted ? { $set: { 'favourites.$[home].muted': true } }
      : { $set: { 'favourites.$[home].price': null }, $unset: { 'favourites.$[home].muted': '' } }, { arrayFilters: [{ 'home.id': body.id }] });
  } else if ('id' in body) {
    const { id } = body;
    const fact = 'fact' in body ? z.strictObject({ [body.fact]: values[body.fact] }).safeParse({ [body.fact]: body.detail ?? undefined }) : null;
    if (fact && !fact.success) return error(400, 'Invalid change.');
    const change = 'step' in body ? { steps: { $slice: [{ $concatArrays: ['$$home.steps', [{ $literal: body.step }]] }, -stepLimit] } }
      : 'undo' in body ? { steps: { $filter: { input: '$$home.steps', cond: { $ne: ['$$this.key', body.undo] } } } }
        : { details: body.detail ? { $mergeObjects: ['$$home.details', { $literal: fact!.data }] }
          : { $unsetField: { field: body.fact, input: '$$home.details' } } };
    const all = { $ifNull: ['$tracking', []] };
    // One update, so a change to another home at the same moment cannot undo this one.
    const saved = await users.updateOne({ ...owner, 'favourites.id': id }, [
      { $set: { tracking: { $cond: [{ $in: [{ $literal: id }, { $ifNull: ['$tracking.id', []] }] }, all,
        { $concatArrays: [all, [{ $literal: { id, steps: [], details: {} } }]] }] } } },
      { $set: { tracking: { $map: { input: '$tracking', as: 'home',
        in: { $cond: [{ $eq: ['$$home.id', { $literal: id }] }, { $mergeObjects: ['$$home', change] }, '$$home'] } } } } },
      { $set: { tracking: { $filter: { input: '$tracking',
        cond: { $or: [{ $gt: [{ $size: '$$this.steps' }, 0] }, { $ne: ['$$this.details', { $literal: {} }] }] } } } } },
    ]);
    if (!saved.matchedCount) return error(404, 'This home is no longer a favourite.');
  } else if (!body.emails) {
    await users.updateOne(owner, { $unset: { favourite_emails: '' } });
  } else {
    if (!favouriteState(account).mail) return error(503, 'Price emails are not available yet.');
    await users.updateOne(owner, [{ $set: { favourite_emails: '$$NOW', favourites: { $map: {
      input: { $ifNull: ['$favourites', []] }, in: { $mergeObjects: ['$$this', { price: null }] } } } } }]);
  }

  const state = favouriteState(await currentAccount(db, req.cookies) as Account | null);
  if ('add' in body && !body.add.some(home => state.homes.some(saved => saved.id === home.id))) return error(403, 'Favourites limit reached.');
  return NextResponse.json(state, { headers: privateHeaders });
}
