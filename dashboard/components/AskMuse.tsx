'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { site } from '@/lib/site';
import { formatPrice } from '@/lib/utils';
import { validateDistrict } from '@/lib/validators';
import styles from './AskMuse.module.css';

const muse = 'https://muse.ai/';
const recipients = {
  sale: 'owner or agent',
  coop: 'co-op provider',
  transfer: 'outgoing tenant',
};
const hints = {
  manual: 'Copy the full request below, then paste it in ',
  copied: 'Request copied. Paste and send it in ',
  shareError: 'Sharing failed. Copy the request and paste it in ',
  share: 'Choose Muse in the share menu, or copy the request and paste it in ',
  web: 'The listing link is included. Paste and send the request in ',
};

interface Props {
  source: string;
  coopPath?: string;
  kind: keyof typeof recipients;
  district: string | null;
  rooms: number | null;
  area: number | null;
  price: number | null;
}

export function AskMuse(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={styles.trigger} aria-haspopup="dialog" onClick={event => {
        // Safari does not focus a clicked button for the dialog to return to.
        event.currentTarget.focus({ preventScroll: true });
        setOpen(true);
      }}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-7 4V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5" />
        </svg>
        Ask Muse
      </button>
      {open && createPortal(<MuseRequest key={props.source} {...props} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function MuseRequest({ source, coopPath, kind, district, rooms, area, price, onClose }: Props & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const initial = `Message the ${recipients[kind]} in German. Say I’m interested and ask about availability and viewing times. Handle replies and ask me before booking or sharing documents.`;
  const [instructions, setInstructions] = useState(initial);
  const [status, setStatus] = useState<'copied' | 'manual' | 'shareError'>();
  const canShare = typeof navigator.share === 'function';
  const postcode = validateDistrict(String(district ?? ''));
  // Only attach public facts and the same validated link as the original offer.
  // Keep search parameters and free-form publisher text out of the instructions.
  const summary = [
    postcode ? postcode + ' Wien' : 'Vienna',
    rooms && Number.isFinite(rooms) && rooms > 0 && rooms + (rooms === 1 ? ' room' : ' rooms'),
    area && Number.isFinite(area) && area > 0 && area + ' m²',
    price && Number.isFinite(price) && price > 0 && formatPrice(price) + (kind === 'sale' ? '' : ' / month'),
  ].filter(Boolean).join(' · ');
  // A co-op provider link may lead to the same homepage for several flats.
  const listing = coopPath && new URL(coopPath, site).href;
  const links = listing ? `Listing ${listing}\nProvider ${source}` : source;
  const request = [instructions.trim(), '', summary, links].join('\n');

  useEffect(() => { dialog.current?.showModal(); }, []);

  function edit(value: string) {
    setInstructions(value);
    setStatus(undefined);
  }

  async function copy(openMuse: boolean) {
    try {
      await navigator.clipboard.writeText(request);
    } catch {
      setStatus('manual');
      return;
    }
    if (!dialog.current?.open) return;
    setStatus('copied');
    if (openMuse) window.open(muse, '_blank', 'noopener,noreferrer');
  }

  async function share() {
    setStatus(undefined);
    try {
      // Some apps only take one field from the share sheet. Keep the link with the request.
      await navigator.share({ text: request });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      setStatus('shareError');
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-label="Ask Muse" onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className={styles.content}>
        <header>
          <h2>Ask Muse</h2>
          <button type="button" aria-label="Close Muse request" onClick={() => dialog.current?.close()}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6" /></svg>
          </button>
        </header>
        <p className={styles.summary}>{summary}</p>
        <a className={styles.source} href={source} title={source} target="_blank" rel="noopener noreferrer">{source}</a>
        {listing && <a className={styles.source} href={listing} target="_blank" rel="noopener noreferrer">Selected flat on Immo-Wien</a>}
        <div className={styles.label}>
          <label htmlFor="muse-instructions">Instructions for Muse</label>
          {instructions !== initial && <button type="button" onClick={() => edit(initial)}>Reset</button>}
        </div>
        <textarea id="muse-instructions" rows={6} value={instructions} onChange={event => edit(event.target.value)} />
        <p className={styles.hint} role="status">
          {hints[status ?? (canShare ? 'share' : 'web')]}
          <a href={muse} target="_blank" rel="noopener noreferrer">Muse</a>.
        </p>
        {status === 'manual' && <textarea readOnly aria-label="Full request to copy" rows={5}
          value={request} ref={node => node?.select()} />}
        <div className={styles.actions}>
          <button type="button" disabled={!instructions.trim()} onClick={canShare ? share : () => copy(false)}>
            {canShare ? 'Share…' : 'Copy only'}
          </button>
          <button type="button" disabled={!instructions.trim()} onClick={() => copy(true)}>
            Copy &amp; open Muse
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 19 19 5M6 5h13v13" />
            </svg>
          </button>
        </div>
      </div>
    </dialog>
  );
}
