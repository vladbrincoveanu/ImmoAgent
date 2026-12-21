import { createRemoteJWKSet, jwtVerify } from 'jose';
import { warmMarketReport } from '@/lib/market-report';
import { getDb } from '@/lib/mongodb';
import { warmRankings } from '@/lib/ranked-purchases';

// Reading every district for the personal ranking takes about 30 seconds.
export const maxDuration = 60;

const issuer = 'https://token.actions.githubusercontent.com';
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const workflow = 'vladbrincoveanu/ImmoAgent/.github/workflows/warm-dashboard.yml@refs/heads/main';

// Only the main-branch job can populate these fixed aggregates. It never receives
// report data, a member session or access to the normal Market API.
export async function POST(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return new Response(null, { status: 401 });
  const verified = await jwtVerify(token, keys, {
    issuer, algorithms: ['RS256'], requiredClaims: ['exp'],
    audience: 'https://immo-wien.xyz/api/stats/market/warm',
  }).catch(() => null);
  if (verified?.payload.repository_id !== '1014914884' || verified.payload.workflow_ref !== workflow) {
    return new Response(null, { status: 401 });
  }

  const db = getDb();
  if (!db) return new Response(null, { status: 503 });
  await (new URL(request.url).searchParams.has('ranking') ? warmRankings(db) : warmMarketReport(db));
  return new Response(null, { status: 204 });
}
