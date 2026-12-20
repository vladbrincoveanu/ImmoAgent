'use client';

import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next';
import { useEffect, useState } from 'react';
import { campaignLink } from '@/lib/campaign';
import { districtPages } from '@/lib/coop-directory';
import { publicPaths, site } from '@/lib/site';

const pages = new Set([...publicPaths, ...districtPages.flatMap(d => Object.values(d.paths)), '/dashboard/taken', '/dashboard/districts-3d', '/legal']);

function publicPage(event: BeforeSendEvent) {
  const { pathname, searchParams } = new URL(event.url);
  const listing = /^\/dashboard\/listings\/[a-f0-9]{24}$/i.test(pathname);
  if (!listing && !pages.has(pathname)) return null;

  // Shared searches can contain budgets, commute destinations and coordinates.
  const path = listing ? '/dashboard/listings/[id]' : pathname;
  return { ...event, url: campaignLink(site + path, searchParams.get('utm_source')) };
}

export function WebAnalytics() {
  const [live, setLive] = useState(false);
  // Keep local tests, preview builds and checks on deployment URLs out of the totals.
  useEffect(() => setLive(location.origin === site), []);
  return live ? <Analytics beforeSend={publicPage} /> : null;
}
