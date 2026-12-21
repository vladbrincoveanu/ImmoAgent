import { indexableListing } from '@/lib/indexable-listings';
import { listingSitemap } from '@/lib/listing-sitemap';
import { purchaseStages } from '@/lib/purchase-quality';

export const revalidate = 900;

export function GET() {
  return listingSitemap('/dashboard', async db => {
    const listings = await db.collection('listings').aggregate([
      ...purchaseStages(indexableListing),
      // Sorting full property documents exceeded the production memory limit.
      { $project: { _id: 1 } }, { $sort: { _id: -1 } }, { $limit: 45000 },
    ], { timeoutMS: 30000 }).toArray();
    return listings.filter(row => /^[a-f0-9]{24}$/.test(String(row._id)))
      .map(row => '/dashboard/listings/' + row._id);
  });
}
