import { measure, recordConversion } from '@/lib/search-conversions';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { site } from '@/lib/site';
import { checkoutCookie, error, hash, nonce, privateHeaders, reserve, sameOrigin, seats } from '@/lib/mcp/access';
import { correctPrice, stripe } from '@/lib/mcp/billing';
import { profileMembership } from '@/lib/mcp/alert-access';
import { currentAccount } from '@/lib/user';
import { deliveryReady } from '@/lib/mcp/key-delivery';
import { campaign, count, limited } from '@/lib/mcp/demand';

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const client = stripe();
  const db = getDb();
  if (!client || !db || !deliveryReady()) return error(503, 'Checkout is currently closed.');
  const parsed = campaign.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Invalid source');
  const { source } = parsed.data;
  try {
    if (await limited(db, req, 'checkout', 4)) return error(429, 'Please try again later.');
    if (await profileMembership(db, await currentAccount(db, req.cookies))) {
      return NextResponse.json({ url: '/mcp/account' }, { headers: privateHeaders });
    }
    const previous = req.cookies.get(checkoutCookie)?.value;
    if (previous) {
      const existing = await seats(db).findOne({ claim_hash: hash(previous) });
      if (existing?.checkout) {
        const session = await client.checkout.sessions.retrieve(existing.checkout);
        if (session.status === 'open' && session.url) return NextResponse.json({ url: session.url }, { headers: privateHeaders });
        if (session.status === 'complete') return NextResponse.json({ url: '/mcp/account' });
        if (session.status === 'expired') await seats(db).deleteOne({ reservation: existing.reservation, state: 'reserved' });
      }
    }
    const price = await client.prices.retrieve(process.env.STRIPE_PRICE_ID!);
    if (!price.active || !correctPrice(price)) return error(503, 'Checkout price unavailable.');
    const claim = nonce();
    const seat = await reserve(db, source, claim);
    if (!seat) return error(409, 'All spots are currently held. Join the waitlist for the next opening.');
    const metadata = { immo_reservation: seat.reservation };
    const base = process.env.VERCEL_ENV === 'production' ? site : req.nextUrl.origin;
    let session;
    try {
      session = await client.checkout.sessions.create({
        mode: 'subscription', allowed_payment_method_types: ['card'], metadata,
        line_items: [{ price: price.id, quantity: 1 }], subscription_data: { metadata },
        expires_at: Math.floor(Date.now() / 1000) + 35 * 60,
        success_url: base + '/mcp/account', cancel_url: base + '/mcp#access',
      }, { idempotencyKey: seat.reservation });
    } catch (e) {
      // Only a URL returned by this route can be used to enter Checkout.
      await seats(db).deleteOne({ reservation: seat.reservation, state: 'reserved' });
      throw e;
    }
    await seats(db).updateOne({ reservation: seat.reservation }, { $set: { checkout: session.id } });
    const res = NextResponse.json({ url: session.url }, { headers: privateHeaders });
    res.cookies.set(checkoutCookie, claim, {
      httpOnly: true, sameSite: 'lax', secure: base.startsWith('https:'), path: '/', maxAge: 86400,
    });
    await measure(timeout => Promise.allSettled([
      count(db, source, 'checkouts', timeout),
      recordConversion(db, req, { event: 'checkout', reservation: seat.reservation }, { source, timeout }),
    ]));
    return res;
  } catch { return error(503, 'Could not open Stripe Checkout. Please try again.'); }
}
