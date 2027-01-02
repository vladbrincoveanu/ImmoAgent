import type { Metadata } from 'next';
import identity from './brand.json';
import { directory, withoutFunds } from './coop-directory';
import { priceCuts } from './price-cut-paths';

export const brand = identity.name;
export const proName = `${brand} Pro`;
export const site = identity.site;
export const capacity = 50;
export const monthlyEuro = 19;
export const freeMcpQueries = 20;
export const freeListings = 20;
export const freeWatches = 1;
export const proWatches = 20;

// false hides the Location page: menu, homepage card, sitemap, and its address redirects to the map.
export const showLocation: boolean = false;

export function pageInfo(path: string, title: string, description: string): Metadata {
  const brandedTitle = `${title} · ${brand}`;
  return {
    title: { absolute: brandedTitle }, description, alternates: { canonical: path },
    openGraph: { type: 'website', siteName: brand, title: brandedTitle, description, url: path, images: ['/vienna.webp'] },
  };
}

export const publicPaths = ['/', '/de', ...Object.values(directory), ...Object.values(withoutFunds),
  ...Object.values(priceCuts), '/dashboard', '/dashboard/map', ...(showLocation ? ['/dashboard/location'] : []), '/vienna-houses', '/around-vienna', '/coop', '/coop/private', '/alerts', '/mcp', '/buyer-check'];

export const historyLimit = 200;

/** Homes the shortlist asks for in one request. */
export const savedBatch = 25;
