import { type NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, hash, nonce, privateHeaders } from '@/lib/mcp/access';
import { accountOrigin, accountRequest, adminMarker, cookieOptions } from '@/lib/user';
import { authorization, connect, disconnect, enabled } from '@/lib/social/accounts';

type Context = { params: Promise<{ channel: string }> };
const headers = { ...privateHeaders, 'Referrer-Policy': 'no-referrer' };
const cookie = 'immo_social_consent';
const path = (channel: string) => '/api/admin/social/' + channel;
const state = (marker: string, channel: string, flow: string) => hash([marker, channel, flow].join('/'));

function back(req: NextRequest, channel: string, result: string) {
  const res = NextResponse.redirect(accountOrigin(req) + '/admin/social?connection=' + result + '&channel=' + channel, { status: 303, headers });
  res.cookies.set(cookie, '', { ...cookieOptions(req, 0), path: path(channel) });
  return res;
}

export async function POST(req: NextRequest, context: Context) {
  const { channel } = await context.params;
  if (channel !== 'instagram' && channel !== 'reddit' && channel !== 'tiktok') return error(404, 'Unknown channel');
  const db = getDb();
  if (!db || !accountRequest(req)) return error(403, 'Invalid origin');
  const marker = await adminMarker(db, req.cookies);
  const form = await req.formData().catch(() => null);
  if (!marker || !form || form.get('profile') !== marker) return error(403, 'Admin access required');
  if (form.get('action') === 'disconnect') {
    await disconnect(db, channel, String(form.get('user')));
    return back(req, channel, 'removed');
  }
  if (form.get('action') !== 'connect' || !enabled(channel)) return back(req, channel, 'failed');
  const flow = Date.now() + '.' + nonce();
  const url = authorization(channel, accountOrigin(req) + path(channel), state(marker, channel, flow));
  const res = NextResponse.redirect(url, { status: 303, headers });
  res.cookies.set(cookie, flow, { ...cookieOptions(req, 600), path: path(channel) });
  return res;
}

export async function GET(req: NextRequest, context: Context) {
  const { channel } = await context.params;
  if (channel !== 'instagram' && channel !== 'reddit' && channel !== 'tiktok') return error(404, 'Unknown channel');
  const db = getDb();
  const marker = db && await adminMarker(db, req.cookies);
  const flow = req.cookies.get(cookie)?.value;
  const age = Date.now() - Number(flow?.split('.')[0]);
  const query = req.nextUrl.searchParams;
  const code = query.get('code') || (channel === 'tiktok' && query.get('auth_code'));
  if (!db || !marker || !flow || !code || query.has('error') || !(age >= 0 && age < 600_000) ||
    query.get('state') !== state(marker, channel, flow)) return back(req, channel, 'failed');
  try {
    await connect(db, channel, accountOrigin(req) + path(channel), code);
    return back(req, channel, 'connected');
  } catch {
    return back(req, channel, 'failed');
  }
}
