'use server';

import { findEntrances } from '@/lib/listing-location';

// Submit by POST. Keep the residential address out of URLs and analytics.
export async function lookup(address: string) {
  return findEntrances(address);
}
