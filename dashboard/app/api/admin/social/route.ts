import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { accountRequest, adminMarker } from '@/lib/user';
import { SocialError } from '@/lib/social/providers';
import { act, readImage } from '@/lib/social/queue';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const db = getDb();
  if (!db || !await adminMarker(db, req.cookies)) return error(403, 'Admin access required');
  return readImage(db, req.nextUrl.searchParams.get('image') || '', true);
}

export async function POST(req: NextRequest) {
  const db = getDb();
  if (!db || !accountRequest(req)) return error(403, 'Invalid origin');
  const marker = await adminMarker(db, req.cookies);
  if (!marker || req.headers.get('X-Immo-Profile') !== marker) return error(403, 'Admin access required');
  if (Number(req.headers.get('content-length')) > 4_300_000) return error(413, 'Image too large.');
  const form = await req.formData().catch(() => null);
  if (!form) return error(400, 'Invalid form');
  try {
    await act(db, form);
    return Response.json({ ok: true }, { headers: privateHeaders });
  } catch (e) {
    return e instanceof SocialError ? error(400, e.message) : error(503, 'Refresh to check the post status.');
  }
}
