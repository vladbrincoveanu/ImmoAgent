import { randomUUID } from 'node:crypto';
import { after, type NextRequest } from 'next/server';
import { type Channel, listingLabels, publicPagePath } from './search-entry';
import { landingAudience, language } from './search-report';

// Only the EU ingestion endpoint accepts events from this integration. A
// personal API key must never be used for capture.
function projectToken() {
  const token = process.env.POSTHOG_PROJECT_TOKEN;
  return process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production' &&
    token && /^phc_[A-Za-z0-9_-]{20,128}$/.test(token) ? token : null;
}

export const posthogEnabled = () => Boolean(projectToken());

export function allowsPosthog(req: NextRequest) {
  return posthogEnabled() && req.cookies.get('immo_analytics')?.value === 'allow' &&
    req.headers.get('dnt') !== '1' && req.headers.get('sec-gpc') !== '1';
}

// Keep arbitrary UTM strings, unique partner tags and referral URLs inside the app.
const socialTag = /^(?:ig|instagram|tt|tiktok|reddit|x|linkedin)_(?:(?:kauf|miete|transfer|cuts|liste)_\d{2}|bio(?:_kauf|_miete|_transfer)?)$/;
const socialNetwork = /^(instagram|tiktok|reddit|linkedin|x)$/;

function publicPage(path: string) {
  return listingLabels.has(path) ? path : publicPagePath(path);
}

export function startAnalytics(path: string, channel: Channel, source: string) {
  const tag = source.toLowerCase();
  const placement = (channel === 'campaign' && socialTag.test(tag)) ||
    (channel === 'referral' && socialNetwork.test(tag)) ? tag : channel;
  return { id: randomUUID(), landing: publicPage(path), channel, placement };
}

export type AnalyticsVisit = ReturnType<typeof startAnalytics>;
export type AnalyticsEvent = 'visit_started' | 'page_viewed' | 'provider_clicked' | 'waitlist_joined' | 'checkout_started';

// Register only after the Mongo transaction committed. Driver retries and
// failed writes must not generate extra events or delay a visitor's response.
export function capture(visit: AnalyticsVisit, events: AnalyticsEvent[], now: Date, page?: string) {
  const token = projectToken();
  const landing = visit.landing;
  if (!token || !landing || !events.length) return;
  const batch = events.map(event => ({
    event, distinct_id: visit.id, timestamp: now.toISOString(),
    properties: {
      $process_person_profile: false, $geoip_disable: true, $is_server: true,
      landing_page: landing, landing_language: language(landing), audience: landingAudience(landing),
      channel: visit.channel, placement: visit.placement,
      ...(event === 'page_viewed' && page && { page: publicPage(page) }),
    },
  }));
  after(async () => {
    try {
      const response = await fetch('https://eu.i.posthog.com/batch/', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: token, batch }),
        redirect: 'error', signal: AbortSignal.timeout(2500), cache: 'no-store',
      });
      if (!response.ok) console.warn('[PostHog] Capture failed', response.status);
    } catch {
      console.warn('[PostHog] Capture unavailable');
    }
  });
}
