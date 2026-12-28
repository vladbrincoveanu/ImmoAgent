'use client';

import { useEffect, useState } from 'react';

// The page can be older than the visit, so the browser says how long ago the scan was.
// A scan older than a day is no proof of freshness, so it says nothing.
export function LastScan({ at, german: de }: { at: string; german: boolean }) {
  const [now, setNow] = useState<number>();
  useEffect(() => setNow(Date.now()), [at]);
  if (!now) return null;
  const minutes = (now - Date.parse(at)) / 60000;
  const relative = new Intl.RelativeTimeFormat(de ? 'de-AT' : 'en', { numeric: 'always' });
  const ago = minutes < 59.5 ? relative.format(-Math.max(1, Math.round(minutes)), 'minute')
    : minutes < 1440 && relative.format(-Math.round(minutes / 60), 'hour');
  return ago && <time dateTime={at}>{de ? 'Letzte Suche nach neuen Angeboten ' : 'Last scan for new listings '}{ago}</time>;
}
