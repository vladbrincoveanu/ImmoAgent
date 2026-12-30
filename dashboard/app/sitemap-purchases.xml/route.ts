import { listingSitemap } from '@/lib/listing-sitemap';
import { indexableCuts } from '@/lib/price-cuts';

export const revalidate = 300;

export function GET() {
  return listingSitemap('/dashboard', async db =>
    (await indexableCuts(db)).map(cut => '/dashboard/listings/' + cut.id));
}
