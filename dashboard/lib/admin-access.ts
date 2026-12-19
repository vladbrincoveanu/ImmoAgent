import type { Db } from 'mongodb';
import type { NextRequest } from 'next/server';
import { getDb } from './mongodb';
import { adminMarker } from './user';
import { adminAllowed, error, sameOrigin } from './mcp/access';
import { limited } from './mcp/demand';

// Same checks, in the same order, as /api/admin/demand. Returns the refusal, or the database once the caller is an admin.
export async function adminDb(req: NextRequest): Promise<Db | Response> {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  if (await limited(db, req, 'admin', 20)) return error(429, 'Please try again later.');
  if (req.headers.has('authorization')) {
    if (!adminAllowed(req)) return error(401, 'Invalid admin password');
  } else {
    const marker = await adminMarker(db, req.cookies);
    if (!marker) return error(401, 'Admin access required');
    if (req.headers.has('X-Immo-Profile') && req.headers.get('X-Immo-Profile') !== marker) {
      return error(403, 'Session changed');
    }
  }
  return db;
}
