import { getDb } from '@/lib/mongodb';
import { readImage } from '@/lib/social/queue';

export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const db = getDb();
  if (!db || !/^[a-f\d-]{36}\.[\w-]{43}$/.test(key)) return new Response(null, { status: 404 });
  return readImage(db, key, false);
}
