import { publicPaths } from '@/lib/site';
import { sitemapXml } from '@/lib/sitemap-xml';

export const dynamic = 'force-static';

export function GET() {
  // Each inventory owns its landing page, even when there are no eligible ads.
  return sitemapXml(publicPaths.filter(path => path !== '/dashboard' && path !== '/coop'));
}
