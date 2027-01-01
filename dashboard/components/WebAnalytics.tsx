'use client';

import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { campaignLink } from '@/lib/campaign';
import { ownDevice } from '@/lib/own-device';
import { onVps } from '@/lib/hosting';
import { entryChannel, entrySource, listingLabels, listingPath, publicPagePath } from '@/lib/search-entry';
import { site } from '@/lib/site';
import { AnalyticsChoice } from './AnalyticsChoice';

function publicPage(event: BeforeSendEvent) {
  if (ownDevice()) return null;
  const { pathname, searchParams } = new URL(event.url);
  const path = publicPagePath(pathname);
  if (!path) return null;
  return { ...event, url: campaignLink(site + path, searchParams.get('utm_source')) };
}

export function WebAnalytics({ optional }: { optional: boolean }) {
  const pathname = usePathname();
  const firstPath = useRef(pathname);
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!local && (location.origin !== site || navigator.webdriver)) return;
    if (ownDevice()) return;
    const page = publicPagePath(pathname);
    if (!page) return;
    const kind = page === listingPath && document.querySelector<HTMLElement>('main[data-listing-kind]')?.dataset.listingKind;
    const group = '/dashboard/listings/[' + kind + ']';
    const path = kind && listingLabels.has(group) ? group : page;
    const url = new URL(location.href);
    const referrer = firstPath.current === pathname ? document.referrer : location.origin;
    const channel = entryChannel(url, referrer);
    if (!channel || !crypto.randomUUID) return;
    const source = entrySource(url, referrer, channel);
    // Kept only in this page's memory. A stale tab cannot credit a later visit.
    const pageKey = crypto.randomUUID();
    function send(event: 'visit' | 'provider') {
      return fetch('/api/search-visit', {
        method: 'POST', keepalive: true, referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event === 'visit' ? { event, pageKey, path, channel, source } : { event, pageKey }),
      }).then(response => response.text()).catch(() => {});
    }
    let arrival: ReturnType<typeof send> | undefined;
    function visit() {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', visit);
      arrival = send('visit');
    }
    function outbound(e: MouseEvent) {
      if (!e.isTrusted || e.defaultPrevented || e.button > 1 || !(e.target instanceof Element)) return;
      const link = e.target.closest<HTMLAnchorElement>('a[data-provider]');
      if (link && /^https?:$/.test(link.protocol) && link.origin !== location.origin) {
        // Provider links open a new tab. Let the landing commit first without delaying navigation.
        void arrival?.then(() => send('provider'));
      }
    }
    if (document.hidden) document.addEventListener('visibilitychange', visit);
    else visit();
    document.addEventListener('click', outbound);
    document.addEventListener('auxclick', outbound);
    return () => {
      document.removeEventListener('visibilitychange', visit);
      document.removeEventListener('click', outbound);
      document.removeEventListener('auxclick', outbound);
    };
  }, [pathname, granted]);

  const [live, setLive] = useState(false);
  // Keep local tests, preview builds and checks on deployment URLs out of the totals.
  useEffect(() => setLive(location.origin === site), []);
  return live ? <>
    {/* Only Vercel serves this script. */}
    {!onVps && <Analytics beforeSend={publicPage} />}
    {optional && pathname !== '/legal' && publicPagePath(pathname) &&
      <AnalyticsChoice de={pathname === '/de' || pathname.startsWith('/de/')} onAllow={() => setGranted(true)} />}
  </> : null;
}
