import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { accounts, sessionFilter } from '@/lib/user';
import { searchOwner } from '@/lib/saved-searches';
import { areaPreferences } from '@/lib/ranking-preferences';
import { listingLocation } from '@/lib/listing-location';
import { validateDistrict } from '@/lib/validators';

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const { account, changed } = await searchOwner(db, req);
  if (!account || changed) return error(401, 'Please sign in again.');
  return NextResponse.json(account.ranking ?? {}, { headers: privateHeaders });
}

const change = z.union([
  z.object({ areas: areaPreferences }),
  z.object({ listing: z.string().regex(/^[a-f0-9]{24}$/), address: z.string().trim().max(180) }),
]);

export async function POST(req: NextRequest) {
  if (!sameOrigin(req) || !req.headers.has('X-Immo-Profile')) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const { account, changed } = await searchOwner(db, req);
  if (changed) return error(409, 'Account changed. Reload this page.');
  const input = change.safeParse(await req.json().catch(() => null));
  if (!input.success) return error(400, 'Check the preference levels or property address.');
  const update = input.data;
  const fields: Record<string, unknown> = {};
  if ('areas' in update) {
    fields['ranking.districts'] = update.areas.districts ?? {};
    fields['ranking.graetzl'] = update.areas.graetzl ?? {};
  } else if (update.address) {
    const row = await db.collection('listings').findOne({ _id: new ObjectId(update.listing),
      is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' } }, { projection: { bezirk: 1 } });
    const bezirk = validateDistrict(String(row?.bezirk ?? ''));
    const pin = listingLocation({ bezirk, address: update.address });
    if (!bezirk || pin.coordinate_source !== 'exact') {
      return error(400, 'No unique entrance in this district. Check the street and house number.');
    }
    fields['ranking.addresses.' + update.listing] = update.address;
  }
  // Guests retain the verified change only in the current React view.
  if (account) {
    const session = sessionFilter(req.cookies);
    if (!session) return error(401, 'Please sign in again.');
    const remove = 'listing' in update && !update.address;
    const owner = await accounts(db).updateOne({ _id: account._id, ...session },
      remove ? { $unset: { ['ranking.addresses.' + update.listing]: '' } } : { $set: fields });
    if (!owner.matchedCount) return error(409, 'Account changed. Reload this page.');
  }
  return NextResponse.json(update, { headers: privateHeaders });
}
