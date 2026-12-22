'use client';

// Client components keep repeated icons out of the page's streamed payload. Next splits any
// piece over 3,200 characters mid-element, and React can then fail to hydrate a slow response.
export function Arrow({ external = false }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={external ? 'M5 19 19 5M6 5h13v13' : 'M3 12h17m-7-7 7 7-7 7'} />
  </svg>;
}

export function Included({ de }: { de: boolean }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
    strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={de ? 'Enthalten' : 'Included'}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
}
