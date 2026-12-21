import { sitemapXml } from '@/lib/sitemap-xml';

// The URL submitted to Search Console must work even when MongoDB is down.
export const dynamic = 'force-static';

export function GET() {
  return sitemapXml([
    '/sitemap-pages.xml',
    '/sitemap-rentals.xml',
    '/sitemap-purchases.xml',
  ], 'sitemapindex');
}
