import { site } from './site';

export function sitemapXml(paths: string[], root: 'urlset' | 'sitemapindex' = 'urlset') {
  const tag = root === 'urlset' ? 'url' : 'sitemap';
  const entries = paths.map(path => {
    const loc = (site + path).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `<${tag}><loc>${loc}</loc></${tag}>`;
  });
  return new Response([
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    ...entries,
    `</${root}>`,
  ].join('\n'), { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}
