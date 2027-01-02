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
    // Sending a link's filters as they came is no choice of the visitor's own.
    const edited = Array.from(event.currentTarget.elements).some(field => field instanceof HTMLInputElement
      ? field.value !== field.defaultValue || field.checked !== field.defaultChecked
      : field instanceof HTMLSelectElement && Array.from(field.options).some(option => option.selected !== option.defaultSelected));
    if (!edited) return;
    const chosen = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, name) => chosen.append(name, String(value)));
    rememberFilters(feed, chosen);
  }} />;
}

export function ResetCoop({ feed, ...link }: Feed & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...link} href={feed === 'transfers' ? '/coop/private' : '/coop'}
    onClick={() => rememberFilters(feed, new URLSearchParams())} />;
}
