import { NextRequest, NextResponse } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, hash, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { loginAvailable } from '@/lib/operator';
import { importSearches, savedSearches } from '@/lib/saved-searches';
import {
  accountOrigin, accountRequest, accounts, cookieOptions, currentAccount, guestCookie, guestId, profileMarker, sessionCookie, sessionFilter,
} from '@/lib/user';

// Only expose the information used by the shared header and listing views.
export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  const account = db && await currentAccount(db, req.cookies);
  return NextResponse.json({
    available: Boolean(db && loginAvailable(req.headers.get('host'))),
    marker: account ? profileMarker(req.cookies) : 'guest',
    initial: account ? Array.from(account.name)[0]?.toUpperCase() : null,
    history: Boolean(account?.history_since),
  }, { headers: privateHeaders });
}

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const data = await req.formData().catch(() => null);
  const action = data?.get('action');
  const redirect = (query = '') => NextResponse.redirect(accountOrigin(req) + '/account' + query,
    { status: 303, headers: privateHeaders });
  const active = sessionFilter(req.cookies);
  const token = req.cookies.get(sessionCookie)?.value;
  // Bind forms to the session that rendered them, even after switching accounts in another tab.
  if (!active || !token || data?.get('form') !== profileMarker(req.cookies)) return redirect('?error=session');
  try {
    const account = await currentAccount(db, req.cookies);
    if (!account) return redirect('?error=session');
    const { _id, name, email, created_at, last_sign_in, history_since, recent } = account;
    const owner = { _id, ...active };
    const users = accounts(db);
    if (action === 'export') {
      return NextResponse.json({ name, email, created_at, last_sign_in, history_since, recent: recent ?? [],
        searches: await savedSearches(db, _id) },
      { headers: { ...privateHeaders, 'Content-Disposition': 'attachment; filename="immoscouter.json"' } });
    }
    if (action === 'signout' || action === 'delete') {
      if (action === 'delete') {
        if (data.get('confirm') !== 'DELETE') return redirect('?error=confirm');
        const deleted = await db.client.withSession(session => session.withTransaction(async () => {
          const result = await users.deleteOne(owner, { session });
          if (!result.deletedCount) return false;
          await db.collection('saved_searches').deleteMany({ user_id: _id }, { session });
          return true;
        }, { timeoutMS: 8000 }));
        if (!deleted) return redirect('?error=session');
      } else {
        await users.updateOne(owner, { $pull: { sessions: { digest: hash(token) } } });
      }
      const res = redirect();
      res.cookies.set(sessionCookie, '', cookieOptions(req, 0));
      return res;
    }
    if (action === 'import') {
      const guest = guestId(req.cookies);
      if (!guest) return redirect('?error=session');
      const moved = await importSearches(db, req, guest, _id);
      if (!moved) return redirect('?error=session');
      const res = redirect();
      res.cookies.delete(guestCookie);
      return res;
    }
    if (action === 'remove') {
      const id = String(data.get('id'));
      if (!ObjectId.isValid(id)) return error(400, 'Invalid search.');
      await db.collection('saved_searches').deleteOne({ _id: new ObjectId(id), user_id: _id });
    } else if (action === 'name') {
      const value = data.get('name');
      if (typeof value !== 'string' || !value.trim() || value.length > 80) return redirect('?error=name');
      await users.updateOne(owner, { $set: { name: value.trim() } });
    } else if (action === 'enable') {
      await users.updateOne(owner, { $set: { history_since: new Date() } });
    } else if (action === 'disable' || action === 'clear') {
      await users.updateOne(owner, { $unset: { recent: '', ...(action === 'disable' && { history_since: '' }) } });
    } else return error(400, 'Invalid action.');
    return redirect();
  } catch {
    return redirect('?error=update');
  }
}
