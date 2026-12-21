import { populatedDistricts, rentalPath } from '@/lib/coop-directory';
import { indexableRentals } from '@/lib/indexable-listings';
import { listingSitemap } from '@/lib/listing-sitemap';

export const revalidate = 300;

export function GET() {
  return listingSitemap('/coop', async db => {
    const rentals = await indexableRentals(db);
    return [
      ...populatedDistricts(rentals).flatMap(d => Object.values(d.paths)),
      ...rentals.map(rentalPath),
    ];
  });
}
