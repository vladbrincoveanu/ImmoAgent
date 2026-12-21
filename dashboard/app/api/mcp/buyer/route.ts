import { publicMcp } from '@/lib/mcp/public';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return publicMcp(req, 'immo-wien-buyer');
}
