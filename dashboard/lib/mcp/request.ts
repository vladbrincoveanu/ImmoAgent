import { getDb } from '@/lib/mongodb';
import { authorize, bearer, error, sameOrigin } from './access';
import { countUsage } from './usage';

export const maxRequestBodySize = 16384;
export const retrySeconds = (retryAt: number) => Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));

// Both transports require a live MCP key and share its per-minute budget.
// Each transport formats its own rate limit response (JSON or JSON-RPC).
export async function mcpAccess(req: Request, via: 'mcp' | 'feedback') {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const key = bearer(req);
  if (!key) return error(401, 'MCP access key required');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const access = await authorize(db, key, via);
  if (access.status === 429) {
    await countUsage(db, 'limited.pro-key');
    return access;
  }
  if (access.status !== 200) return error(access.status, 'Invalid or expired key');
  return { db, keyHash: key.key_hash, includeDerStandard: access.includeDerStandard };
}
