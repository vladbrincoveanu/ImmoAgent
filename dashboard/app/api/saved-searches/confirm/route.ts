import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';

import { confirmFreeAlert } from '@/lib/free-alert';
import { activeSeat } from '@/lib/mcp/alert-access';
import { seats } from '@/lib/mcp/access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token');
  if (!token) {
    return NextResponse.redirect(new URL('/?confirmed=error', req.url));
  }
  const db = getDb();
  if (!db) {
    return NextResponse.redirect(new URL('/?confirmed=error', req.url));
  }
  // A confirmation link can be opened on a different device. Check the
  // original reservation, never the visitor's cookies or the numeric seat ID.
  const alert = await db.collection('alert_subscriptions').findOne(
    { confirm_token: token, confirmed: false }, { projection: { pro_reservation: 1, free: 1, language: 1 } });
  if (!alert) return NextResponse.redirect(new URL('/?confirmed=already', req.url));
  if (alert.free === true) {
    const result = await confirmFreeAlert(db, alert, token) ? 'ok' : 'already';
    return NextResponse.redirect(new URL((alert.language === 'de' ? '/de' : '/') + '?confirmed=' + result, req.url));
  }
  if (!alert.pro_reservation || !await seats(db).findOne({ ...activeSeat(), reservation: alert.pro_reservation })) {
    return NextResponse.redirect(new URL('/alerts', req.url));
  }
  const result = await db.collection('alert_subscriptions').findOneAndUpdate(
    { _id: alert._id, confirm_token: token, confirmed: false, pro_reservation: alert.pro_reservation },
    { $unset: { confirm_token: '' }, $set: { confirmed: true, confirmed_at: new Date() } },
  );
  if (!result) {
    return NextResponse.redirect(new URL('/?confirmed=already', req.url));
  }
  return NextResponse.redirect(new URL('/?confirmed=ok', req.url));
}
