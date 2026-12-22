import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { accountRequest } from '@/lib/user';
import { error } from '@/lib/mcp/access';
import { recordConversion, searchEvent } from '@/lib/search-conversions';

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(403, 'Invalid origin');
  const parsed = searchEvent.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Invalid visit');
  const db = getDb();
  if (db) await recordConversion(db, req, parsed.data, parsed.data.event === 'visit' ? { source: parsed.data.source } : {});
  return new Response(null, { status: 204 });
}
