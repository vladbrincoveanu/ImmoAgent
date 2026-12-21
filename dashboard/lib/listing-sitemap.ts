import type { Db } from 'mongodb';
import { connection } from 'next/server';
import { getDb } from './mongodb';
import { sitemapXml } from './sitemap-xml';

export async function listingSitemap(landing: '/coop' | '/dashboard', paths: (db: Db) => Promise<string[]>) {
  // Prerender the production feeds and let Next refresh them independently.
  // Local and preview instances use live data that can change after the build.
  if (process.env.VERCEL_ENV !== 'production') await connection();
  try {
    const db = getDb();
    if (!db) throw new Error('Missing database');
    const inventory = await paths(db);
    return sitemapXml([landing, ...inventory.slice(0, 49_999)]);
  } catch (error) {
    // Never replace a complete feed with a successful but partial response.
    console.error('[sitemap] Inventory unavailable', landing, error instanceof Error ? error.name : 'unknown');
    return new Response(null, {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
    });
  }
}
