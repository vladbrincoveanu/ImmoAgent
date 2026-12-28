import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { accountRequest, adminMarker } from '@/lib/user';
import { SocialError } from '@/lib/social/providers';
import { loadPriceCuts } from '@/lib/price-cuts';
import { comparison } from '@/lib/social/stories';
import { act, readImage, readVideo } from '@/lib/social/queue';

// Private video previews can stream for longer than a minute.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const db = getDb();
  if (!db || !await adminMarker(db, req.cookies)) return error(403, 'Admin access required');
  if (req.nextUrl.searchParams.has('comparison')) {
    const { cuts, loadedAt } = await loadPriceCuts(db);
    const story = comparison(cuts, loadedAt);
    return story ? Response.json(story, { headers: privateHeaders })
      : error(404, 'No three districts share an asking price in the current report. Try the commute example.');
  }
  const video = req.nextUrl.searchParams.get('video');
  if (video) return readVideo(db, video, true, req);
  return readImage(db, req.nextUrl.searchParams.get('image') || '', true);
}

export async function POST(req: NextRequest) {
  const db = getDb();
  if (!db || !accountRequest(req)) return error(403, 'Invalid origin');
  const marker = await adminMarker(db, req.cookies);
  if (!marker || req.headers.get('X-Immo-Profile') !== marker) return error(403, 'Admin access required');
  if (Number(req.headers.get('content-length')) > 4_300_000) return error(413, 'Upload too large.');
  const form = await req.formData().catch(() => null);
  if (!form) return error(400, 'Invalid form');
  try {
    await act(db, form);
    return Response.json({ ok: true }, { headers: privateHeaders });
  } catch (e) {
    return e instanceof SocialError ? error(400, e.message) : error(503, 'Refresh to check the post status.');
  }
}
