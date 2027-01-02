'use client';

import { useRouter } from 'next/navigation';
import { useEffect, type AnchorHTMLAttributes } from 'react';
import { rememberFilters, rememberedUrl } from '@/lib/filter-memory';

type Feed = { feed: 'coop' | 'transfers' };

/** Keeps a submitted co-op search and brings it back after a move within the site. */
export function RememberCoop({ feed }: Feed) {
  const router = useRouter();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // The form always sends its search box, even empty. A link to one district has none.
    if (params.has('q')) rememberFilters(feed, params);
    const url = rememberedUrl();
    if (url) router.replace(url);
  }, [feed, router]);
  return null;
}

export function ResetCoop({ feed, ...link }: Feed & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...link} href={feed === 'transfers' ? '/coop/private' : '/coop'}
    onClick={() => rememberFilters(feed, new URLSearchParams())} />;
}
