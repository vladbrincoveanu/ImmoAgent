'use client';

import { freeListings, monthlyEuro } from '@/lib/site';
import { useOfferTracking } from './useOfferTracking';

export function ProResults({ total, shown = freeListings, className }: { total?: number | null; shown?: number; className: string }) {
  const { price, onClick } = useOfferTracking('explore');
  return <aside aria-label="Pro" data-testid="pro-results" className={className}>
    <strong>Free searches show the top {shown} homes for sale.</strong>{' '}
    Pro shows {total ? `all ${total.toLocaleString('en')}` : 'the rest'} for <span ref={price}>€{monthlyEuro} a month</span>.{' '}
    <a className="font-medium underline underline-offset-4" href="/mcp#access" onClick={onClick}>Get Pro</a>
    {' · '}<a className="underline underline-offset-4" href="/alerts">Already have Pro? Sign in</a>
  </aside>;
}
