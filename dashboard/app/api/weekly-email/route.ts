import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { site } from '@/lib/site';
import { stopWeeklyMail } from '@/lib/user';

const token = (req: NextRequest) => req.nextUrl.searchParams.get('stop')?.match(/^[\w-]{43}$/)?.[0];

// Mail scanners open links, so opening one only leads to the button.
export function GET(req: NextRequest) {
  return new Response(null, { status: 303, headers: { ...privateHeaders, 'Referrer-Policy': 'no-referrer',
    Location: site + '/sale-alert#unsubscribe/' + (token(req) ?? '') } });
}

// Mail apps send this for their own Unsubscribe button (RFC 8058). They have no session or origin, so the token is the proof.
export async function POST(req: NextRequest) {
  const stop = token(req);
  if (!stop) return error(400, 'Invalid link');
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  await stopWeeklyMail(db, stop);
  return Response.json({ ok: true }, { headers: privateHeaders });
}
