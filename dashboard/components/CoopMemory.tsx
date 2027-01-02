'use client';

import { useRouter } from 'next/navigation';
import { useEffect, type AnchorHTMLAttributes, type FormHTMLAttributes } from 'react';
import { rememberFilters, rememberedUrl } from '@/lib/filter-memory';

type Feed = { feed: 'coop' | 'transfers' };

/** Keeps a submitted co-op search and brings it back after a move within the site.
 * Key it by the search, so its fields and the restored address always agree. */
export function CoopForm({ feed, ...form }: Feed & FormHTMLAttributes<HTMLFormElement>) {
  const router = useRouter();
  useEffect(() => {
    const url = rememberedUrl();
    if (url) router.replace(url);
  }, [router]);
  return <form {...form} onSubmit={event => {
    const chosen = new URLSearchParams(), shown = new URLSearchParams();
    // An unticked box is missing from the data but still a field of the form.
    const { elements } = event.currentTarget;
    new FormData(event.currentTarget).forEach((value, name) => { if (value) chosen.append(name, String(value)); });
    new URLSearchParams(window.location.search).forEach((value, name) => { if (value && elements.namedItem(name)) shown.append(name, value); });
    chosen.sort();
    shown.sort();
    // Sending a link's filters unchanged is no choice of the visitor's own.
    if (chosen.toString() !== shown.toString()) rememberFilters(feed, chosen);
  }} />;
}

export function ResetCoop({ feed, ...link }: Feed & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...link} href={feed === 'transfers' ? '/coop/private' : '/coop'}
    onClick={() => rememberFilters(feed, new URLSearchParams())} />;
}
