import type { NextRequest } from 'next/server';
import { getDb } from './mongodb';
import { error, sameOrigin } from './mcp/access';
import { memberReservation } from './mcp/alert-access';

export async function marketAccess(request: NextRequest) {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  try {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    if (!await memberReservation(db, request.cookies)) return error(402, 'Market history requires ImmoScouter Pro.');
    return db;
  } catch {
    return error(503, 'Could not verify Pro access.');
  }
}
