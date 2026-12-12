import { purchaseStages } from '@/lib/purchase-quality';
import type { MetadataRoute } from 'next';
import { publicPaths, site } from '@/lib/site';
import { getDb } from '@/lib/mongodb';
import { indexableListing } from '@/lib/indexable-listings';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = publicPaths.map(path => ({ url: site + path }));
  const db = getDb();
  if (!db) return pages;
  try {
    const listings = await db.collection('listings').aggregate([
      ...purchaseStages(indexableListing),
      { $sort: { _id: -1 } }, { $limit: 45000 }, { $project: { _id: 1 } },
    ], { timeoutMS: 3000 }).toArray();
    return pages.concat(listings.filter(row => /^[a-f0-9]{24}$/.test(String(row._id)))
      .map(row => ({ url: site + '/dashboard/listings/' + row._id })));
  } catch {
    return pages;
  }
}
