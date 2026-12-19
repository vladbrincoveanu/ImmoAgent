import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/mongodb';
import { site } from '@/lib/site';
import { checkoutCookie, error, hash, nonce, privateHeaders, profileSeat, sameOrigin, seats } from '@/lib/mcp/access';
import { activeSeat, endAlertSession, newAlertSession, profileMembership } from '@/lib/mcp/alert-access';
import { accountRequest, accountTransaction, currentAccount, lockProfile, profileMarker } from '@/lib/user';
import { stripe } from '@/lib/mcp/billing';
import { initialKey } from '@/lib/mcp/key-delivery';

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const action = z.enum(['claim', 'rotate', 'portal', 'alerts', 'signout', 'profile-create', 'profile-replace'])
    .safeParse((await req.json().catch(() => null))?.action);
  if (!action.success) return error(400, 'Invalid request');
  if (action.data === 'profile-create' || action.data === 'profile-replace') {
    if (!accountRequest(req)) return error(403, 'Invalid origin');
    if (req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) return error(409, 'Account changed. Reload this page.');
    const member = await profileMembership(db, await currentAccount(db, req.cookies));
    if (!member) return error(403, 'Sign in with the linked Pro account.');
    const key = 'immo_mcp_' + nonce();
    const updated = await accountTransaction(db, async options => {
      if (!await lockProfile(db, req.cookies, member.accountId, options)) return false;
      const result = await seats(db).updateOne({
        ...profileSeat(member.accountId), ...activeSeat(), reservation: member.reservation,
        key_hash: { $exists: action.data === 'profile-replace' },
      }, { $set: { key_hash: hash(key) } }, options);
      return result.matchedCount === 1;
    });
    if (!updated) return error(409, 'Your access or key changed. Reload this page.');
    return NextResponse.json({ key }, { headers: privateHeaders });
  }
  // An AI client only gets a read key. It cannot change billing or rotate keys.
  const owner = /^Bearer (immo_owner_[a-zA-Z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '');
  const owner_hash = owner && hash(owner[1]);
  if (action.data === 'signout') {
    const res = NextResponse.json({ ok: true }, { headers: privateHeaders });
    await endAlertSession(db, req, res);
    return res;
  }
  const session = newAlertSession();
  if (action.data === 'alerts') {
    if (!owner_hash) return error(401, 'Enter your management key.');
    const result = await seats(db).updateOne({ owner_hash, ...activeSeat() }, { $push: session.push });
    if (!result.matchedCount) return error(401, 'Check your management key and subscription.');
    const res = NextResponse.json({ ok: true }, { headers: privateHeaders });
    session.attach(res, req);
    return res;
  }
  if (action.data === 'portal') {
    const client = stripe();
    if (!client || !owner_hash) return error(401, 'Enter your management key.');
    const seat = await seats(db).findOne({ owner_hash });
    if (!seat?.customer) return error(401, 'Invalid management key.');
    try {
      const session = await client.billingPortal.sessions.create({
        customer: seat.customer, return_url: site + '/mcp/account',
      });
      return Response.json({ url: session.url }, { headers: privateHeaders });
    } catch { return error(503, 'Billing portal unavailable. Please contact support.'); }
  }

  const claim = req.cookies.get(checkoutCookie)?.value;
  const claiming = action.data === 'claim';
  if (claiming ? !claim : !owner_hash) return error(401, 'Use the browser that opened Checkout or enter your management key.');
  const pending = claiming ? await seats(db).findOne({ claim_hash: hash(claim!), ...activeSeat() },
    { projection: { reservation: 1, key_hash: 1 } }) : null;
  // Old paid seats have no key until claimed. New ones have already been
  // issued a key by the webhook, even if SMTP is still retrying.
  const key = pending?.key_hash ? initialKey(pending.reservation) : 'immo_mcp_' + nonce();
  const managementKey = claiming ? 'immo_owner_' + nonce() : undefined;
  // Only a signed paid event can activate the seat. A redirect or a pasted
  // Checkout ID is insufficient. Claim and rotation are atomic and single-use.
  const result = await seats(db).updateOne({
    ...(claiming ? { claim_hash: hash(claim!), key_hash: pending?.key_hash ? hash(key) : { $exists: false } }
      : { owner_hash: owner_hash! }),
    ...activeSeat(),
  }, { $set: { key_hash: hash(key), ...(managementKey && { owner_hash: hash(managementKey) }) },
    ...(claiming && { $push: session.push }), $unset: { claim_hash: '', ...(!claiming && { key_mail: '' }) } });
  if (!result.matchedCount) return error(409, claiming
    ? 'No confirmed payment ready to claim. If you just paid, wait a moment and try again.'
    : 'This key is invalid or inactive.');
  const res = NextResponse.json({ key, managementKey }, { headers: privateHeaders });
  if (claiming) {
    res.cookies.delete(checkoutCookie);
    session.attach(res, req);
  }
  return res;
}
