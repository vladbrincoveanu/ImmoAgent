'use client';

import { useEffect, useState } from 'react';
import { site } from '@/lib/site';
import { formatPrice } from '@/lib/utils';

const recipients = {
  sale: 'owner or agent',
  coop: 'co-op provider',
  transfer: 'outgoing tenant',
};

interface Props {
  className: string;
  kind: keyof typeof recipients;
  /** The original ad or the provider's page. */
  source: string;
  /** A provider link may lead to the same homepage for several flats, so co-ops add our page. */
  coopPath?: string;
  district?: string | null;
  rooms?: number | null;
  area?: number | null;
  price?: number | null;
}

/** Opens Muse with a request about this home. Phones hand muse.ai/chat links to the installed app. */
export function AskMuse({ className, kind, source, coopPath, district, rooms, area, price }: Props) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 4000);
    return () => clearTimeout(timeout);
  }, [copied]);

  // Only public facts. Leave out the buyer's search, commute and financing, and the publisher's own text.
  const facts = [
    district ? district + ' Wien' : 'Vienna',
    rooms && rooms > 0 && rooms + (rooms === 1 ? ' room' : ' rooms'),
    area && area > 0 && area + ' m²',
    price && price > 0 && formatPrice(price) + (kind === 'sale' ? '' : ' / month'),
  ].filter(Boolean).join(' · ');
  const request = [
    `Message the ${recipients[kind]} in German. Say I’m interested and ask about availability and viewing times. `
      + 'Show me the message before you send it, and ask me before booking or sharing documents.',
    '',
    facts,
    ...(coopPath ? ['Listing ' + new URL(coopPath, site).href, 'Provider ' + source] : [source]),
  ].join('\n');

  // Muse does not document the prompt link. Copy the text too, so it can be pasted if Muse opens empty.
  const copy = () => { navigator.clipboard?.writeText(request).then(() => setCopied(true)).catch(() => {}); };

  return (
    <a className={className} href={'https://muse.ai/chat?prompt=' + encodeURIComponent(request)}
      target="_blank" rel="noopener noreferrer" onClick={copy} aria-live="polite"
      title="Opens Muse, Meta’s AI assistant, with a message about this home. Also copies the message.">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-7 4V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5" />
      </svg>
      {copied ? 'Text copied' : 'Ask Muse'}
    </a>
  );
}
