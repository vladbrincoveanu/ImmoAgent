import { sitemapXml } from '@/lib/sitemap-xml';

// Keep old sitemap URLs valid without advertising third-party listing copies.
export function GET() {
  return sitemapXml(['/dashboard']);
}
