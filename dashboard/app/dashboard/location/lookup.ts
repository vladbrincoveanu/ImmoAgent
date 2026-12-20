'use server';

import { searchLocations } from '@/lib/location-search';

// Submit by POST. Keep the residential address out of URLs and analytics.
export async function lookup(address: string) {
  return searchLocations(address);
}
