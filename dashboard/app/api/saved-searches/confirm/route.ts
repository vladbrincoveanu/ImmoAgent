import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';

import { alertPage } from '@/lib/alert-page';
import { confirmFreeAlert } from '@/lib/free-alert';
import { activeSeat } from '@/lib/mcp/alert-access';
import { seats } from '@/lib/mcp/access';
import { accountOrigin } from '@/lib/user';

export const dynamic = 'force-dynamic';

// A free alert is confirmed by the button on its page. Pro alerts still confirm on the link itself.
export const GET = (req: NextRequest) => confirm(req, false);
export const POST = (req: NextRequest) => confirm(req, true);

async function confirm(req: NextRequest, pressed: boolean) {
  const token = req.nextUrl.searchParams.get('token');
  if (!token) {
    return NextResponse.redirect(new URL('/?confirmed=error', accountOrigin(req)));
  }
  const db = getDb();
  if (!db) {
    return NextResponse.redirect(new URL('/?confirmed=error', accountOrigin(req)));
  }
  // A confirmation link can be opened on a different device. Check the
  // original reservation, never the visitor's cookies or the numeric seat ID.
  const alert = await db.collection('alert_subscriptions').findOne(
    { confirm_token: token, confirmed: false }, { projection: { pro_reservation: 1, free: 1, language: 1 } });
  const home = (alert?.language ?? req.nextUrl.searchParams.get('lang')) === 'de' ? '/de' : '/';
  if (!alert) return NextResponse.redirect(new URL(home + '?confirmed=already', accountOrigin(req)), 303);
  if (alert.free === true) {
    if (!pressed) return home === '/de'
      ? alertPage(200, 'Wohnungsalarm starten', 'Du bekommst dann eine E-Mail, sobald eine passende Wohnung erscheint.', 'Alarm starten')
      : alertPage(200, 'Start your co-op alert', 'You’ll get an email when a matching home appears.', 'Start alert', 'en');
    const result = await confirmFreeAlert(db, alert, token) ? 'ok' : 'already';
    return NextResponse.redirect(new URL(home + '?confirmed=' + result, accountOrigin(req)), 303);
  }
  if (!alert.pro_reservation || !await seats(db).findOne({ ...activeSeat(), reservation: alert.pro_reservation })) {
    return NextResponse.redirect(new URL('/alerts', accountOrigin(req)));
  }
  const result = await db.collection('alert_subscriptions').findOneAndUpdate(
    { _id: alert._id, confirm_token: token, confirmed: false, pro_reservation: alert.pro_reservation },
    { $unset: { confirm_token: '' }, $set: { confirmed: true, confirmed_at: new Date() } },
  );
  if (!result) {
    return NextResponse.redirect(new URL('/?confirmed=already', accountOrigin(req)));
  }
  return NextResponse.redirect(new URL('/?confirmed=ok', accountOrigin(req)));
}
