'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

const maxAge = 5 * 60_000;

// After a quiet spell the edge serves the old page and builds a new one. Ask for that one once it should be ready.
export function FreshPage({ at }: { at: number }) {
  const router = useRouter();
  useEffect(() => {
    if (Date.now() - at < maxAge) return;
    const timer = setTimeout(() => router.refresh(), 5000);
    return () => clearTimeout(timer);
  }, [at, router]);
  return null;
}
