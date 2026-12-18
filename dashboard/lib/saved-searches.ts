import type { ClientSession, Db } from 'mongodb';
import type { NextRequest } from 'next/server';
import { filtersFromParams, paramsFromFilters } from './filters';
import { accounts, currentAccount, guestId, profileMarker, sessionFilter } from './user';

export async function searchOwner(db: Db, req: NextRequest) {
  const account = await currentAccount(db, req.cookies);
  const marker = req.headers.get('X-Immo-Profile');
  return {
    id: account?._id ?? guestId(req.cookies),
    account,
    changed: marker !== null && marker !== (account ? profileMarker(req.cookies) : 'guest'),
  };
}

// Older guest bookmarks stored the whole query string, including unrelated
// parameters. Only copy recognized filters into links, exports or an account.
export function searchParams(input: unknown) {
  const params = new URLSearchParams();
  if (input && typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) if (typeof v === 'string') params.set(k, v);
  }
  return Object.fromEntries(paramsFromFilters(filtersFromParams(params)));
}

export async function importSearches(db: Db, req: NextRequest, guest: string, id: string) {
  const searches = db.collection('saved_searches');
  return addToAccount(db, req, id, async session => {
    const rows = await searches.find({ user_id: guest }, { session, projection: { params: 1 } }).toArray();
    if (rows.length) await searches.bulkWrite(rows.map(row => ({ updateOne: {
      filter: { _id: row._id, user_id: guest },
      update: { $set: { user_id: id, params: searchParams(row.params) } },
    } })), { session });
  });
}

export async function savedSearches(db: Db, user_id: string) {
  const rows = await db.collection('saved_searches').find({ user_id }).sort({ created_at: -1 }).toArray();
  return rows.map(s => ({
    _id: s._id.toString(), name: String(s.name), params: searchParams(s.params), created_at: s.created_at,
    last_match_count: s.last_match_count ?? null,
  }));
}

// Serialize new saves and guest imports with account deletion. A concurrent
// deletion must not leave orphaned searches for a later signup.
export async function addToAccount(db: Db, req: NextRequest, id: string, write: (session: ClientSession) => Promise<unknown>) {
  const active = sessionFilter(req.cookies);
  if (!active) return false;
  return db.client.withSession(session => session.withTransaction(async () => {
    const owner = await accounts(db).updateOne({ _id: id, ...active }, { $inc: { search_revision: 1 } }, { session });
    if (!owner.matchedCount) return false;
    await write(session);
    return true;
  }, { timeoutMS: 8000 }));
}
