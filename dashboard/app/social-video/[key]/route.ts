import { getDb } from '@/lib/mongodb';
import { readVideo } from '@/lib/social/queue';

export const maxDuration = 300;

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const db = getDb();
  if (!db || !/^[a-f\d-]{36}\.[\w-]{43}$/.test(key)) return new Response(null, { status: 404 });
  return readVideo(db, key, false, req);
}
