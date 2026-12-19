'use client';

import { useCallback, useEffect, useRef, type MouseEvent } from 'react';
import { campaignSource } from '@/lib/campaign';
import type { OfferAction } from '@/lib/offer';
import { site } from '@/lib/site';

export function offerSource() {
  return campaignSource(new URLSearchParams(location.search).get('utm_source')) || 'direct';
}

export function useOfferTracking(action: OfferAction) {
  const price = useRef<HTMLSpanElement>(null);
  const seen = useRef<OfferAction | null>(null);

  const record = useCallback((event: 'view' | 'click') => {
    if (document.visibilityState !== 'visible') return;
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    if (!local && (location.origin !== site || navigator.webdriver)) return;
    const source = offerSource();
    const send = (event: 'view' | 'click') => {
      void fetch('/api/beta/view', {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, action, source }),
      }).catch(() => {});
    };
    // A quick click can beat the visibility timer. Count the offer once either way.
    if (seen.current !== action) {
      seen.current = action;
      send('view');
    }
    if (event === 'click') send('click');
  }, [action]);

  useEffect(() => {
    if (!price.current || !window.IntersectionObserver) return;
    let timer: ReturnType<typeof setTimeout>;
    let visible = false;
    function schedule() {
      clearTimeout(timer);
      if (visible && !document.hidden && seen.current !== action) {
        timer = setTimeout(() => record('view'), 1000);
      }
    }
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      schedule();
    }, { threshold: 0.5 });
    observer.observe(price.current);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [action, record]);

  return { price, onClick: (e: MouseEvent) => { if (e.isTrusted) record('click'); } };
}
