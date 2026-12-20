import { purchaseStages } from '@/lib/purchase-quality';
import type { MetadataRoute } from 'next';
import { publicPaths, site } from '@/lib/site';
import { getDb } from '@/lib/mongodb';
import { indexableListing, indexableRentals } from '@/lib/indexable-listings';
import { populatedDistricts, rentalPath } from '@/lib/coop-directory';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = publicPaths.map(path => ({ url: site + path }));
  const db = getDb();
  if (!db) return pages;
  const [listings, rentals] = await Promise.all([
    db.collection('listings').aggregate([
      ...purchaseStages(indexableListing),
      // Sorting full property documents exceeded the production memory limit
      // and silently removed every listing from the sitemap.
      { $project: { _id: 1 } }, { $sort: { _id: -1 } }, { $limit: 45000 },
    ], { timeoutMS: 10000 }).toArray().catch(error => {
      console.error('[sitemap] Purchase listings unavailable', error.codeName ?? error.name);
      return [];
    }),
    indexableRentals(db).catch(error => {
      console.error('[sitemap] Co-op rentals unavailable', error.codeName ?? error.name);
      return [];
    }),
  ]);
  return [
    ...pages,
    ...populatedDistricts(rentals).flatMap(d => Object.values(d.paths).map(path => ({ url: site + path }))),
    ...rentals.map(home => ({ url: site + rentalPath(home) })),
    ...listings.filter(row => /^[a-f0-9]{24}$/.test(String(row._id)))
      .map(row => ({ url: site + '/dashboard/listings/' + row._id })),
  ].slice(0, 50000);
}
