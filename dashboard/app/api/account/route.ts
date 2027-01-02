import { NextRequest, NextResponse } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, hash, privateHeaders, profileSeat, sameOrigin, seats } from '@/lib/mcp/access';
import { membership } from '@/lib/mcp/alert-access';
import { loginAvailable } from '@/lib/operator';
import { historyLimit } from '@/lib/site';
import { importSearches, savedSearches } from '@/lib/saved-searches';
import { enabled as shortlists } from '@/lib/shortlist/config';
import { orders, previews, quotes, saved } from '@/lib/shortlist/orders';
import {
  accountOrigin, accountRequest, accounts, accountTransaction, cookieOptions, currentAccount, favouriteState,
  guestCookie, guestId, profileMarker, sessionCookie, sessionFilter,
} from '@/lib/user';

// Only expose the information used by the shared header and listing views.
export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  const account = db && await currentAccount(db, req.cookies);
  const member = db && await membership(db, req.cookies, account);
  return NextResponse.json({
    available: Boolean(db && loginAvailable(req.headers.get('host'))),
    marker: account ? profileMarker(req.cookies) : 'guest',
    initial: account ? Array.from(account.name)[0]?.toUpperCase() : null,
    history: Boolean(account?.history_since),
    marks: Boolean(account?.history_limit),
    watching: account?.watching?.map(home => home.id) ?? [],
    favourites: favouriteState(account || null),
    profilePro: Boolean(member?.accountId),
    pro: Boolean(member),
    admin: account?.admin === true,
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
    const account = await currentAccount(db, req.cookies, { history: action === 'export' });
    if (!account) return redirect('?error=session');
    const { _id, name, email, created_at, last_sign_in, history_since, recent, watching, weekly } = account;
    const owner = { _id, ...active };
    const users = accounts(db);
    if (action === 'export') {
      return NextResponse.json({ name, email, created_at, last_sign_in, history_since, recent: recent ?? [],
        weekly_email_since: weekly?.start,
        ranking: account.ranking, watching: watching?.map(({ id, price, since }) => ({ id, price, since })) ?? [],
        favourites: account.favourites?.map(({ id, since, muted }) => ({ id, since, price_emails: !muted })) ?? [],
        favourite_emails_since: account.favourite_emails, favourite_records: account.tracking ?? [],
        searches: await savedSearches(db, _id),
        ...(shortlists() && {
          shortlistSearches: await saved(db).find({owner:_id},{projection:{query:1,_id:0}}).toArray(),
          shortlists: await orders(db).find({owner:_id},{projection:{
            _id:0,query:1,checked:1,status:1,cents:1,outcome:1,
          }}).toArray(),
        }) },
      { headers: { ...privateHeaders, 'Content-Disposition': 'attachment; filename="immo-wien.json"' } });
    }
    if (action === 'signout' || action === 'delete') {
      if (action === 'delete') {
        if (data.get('confirm') !== 'DELETE') return redirect('?error=confirm');
        const deleted = await accountTransaction(db, async options => {
          // A still-open Stripe tab must retain an order to fulfil. A concurrent
          // reservation writes this same profile, so the transaction will retry.
          if (shortlists() && await orders(db).findOne({owner:_id,status:'pending'},
            {...options,projection:{_id:1}})) return 'pending';
          const result = await users.deleteOne(owner, options);
          if (!result.deletedCount) return false;
          // A complimentary key and its alert destinations belong to this
          // profile alone. Paid reservations keep their independent lifecycle.
          const grant = await seats(db).findOneAndDelete(profileSeat(_id), { ...options, projection: { reservation: 1 } });
          if (grant?.reservation) {
            await db.collection('alert_subscriptions').deleteMany({ pro_reservation: grant.reservation }, options);
          }
          await db.collection('saved_searches').deleteMany({ user_id: _id }, options);
          if (shortlists()) {
            await orders(db).deleteMany({owner:_id},options);
            await quotes(db).deleteMany({owner:_id},options);
            await saved(db).deleteMany({owner:_id},options);
            await previews(db).updateMany({'grant.owner':_id},{$unset:{grant:''}},options);
          }
          return true;
        });
        if (deleted === 'pending') return NextResponse.redirect(accountOrigin(req) + '/shortlist?mine=1&problem=deletion',
          { status: 303, headers: privateHeaders });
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
    } else if (action === 'unwatch') {
      await users.updateOne(owner, { $pull: { watching: { id: String(data.get('id')) } } });
    } else if (action === 'name') {
      const value = data.get('name');
      if (typeof value !== 'string' || !value.trim() || value.length > 80) return redirect('?error=name');
      await users.updateOne(owner, { $set: { name: value.trim() } });
    } else if (action === 'weekly-on') {
      await users.updateOne(owner, { $set: { 'weekly.start': new Date() } });
    } else if (action === 'weekly-off') {
      await users.updateOne(owner, { $unset: { weekly: '' } });
    } else if (action === 'enable') {
      await users.updateOne(owner, { $set: { history_since: new Date(), history_limit: historyLimit } });
    } else if (action === 'disable' || action === 'clear') {
      await users.updateOne(owner, { $unset: { recent: '', ...(action === 'disable' && { history_since: '', history_limit: '' }) } });
    } else return error(400, 'Invalid action.');
    return redirect();
  } catch {
    return redirect('?error=update');
  }
}
