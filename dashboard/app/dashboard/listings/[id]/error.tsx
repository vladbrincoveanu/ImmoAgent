'use client';

import { useSearchParams } from 'next/navigation';

/** A database outage says nothing about the ad, so never call it removed here. */
export default function ListingUnavailable() {
  const search = useSearchParams();
  return <main className="wrap py-16">
    <h1 className="text-2xl font-medium">Couldn’t load this home</h1>
    <p role="alert">This is a temporary problem on our side. The ad may still be online.</p>
    <p className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
      <button type="button" className="underline" onClick={() => window.location.reload()}>Try again</button>
      <a className="underline" href={'/dashboard' + (search.size ? '?' + search : '')}>Back to the dashboard</a>
    </p>
  </main>;
}
