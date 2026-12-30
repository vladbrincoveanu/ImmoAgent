'use client';

import { useEffect, useState } from 'react';
import { ownDevice } from '@/lib/own-device';

type Choice = 'allow' | 'decline';

function readChoice() {
  const value = document.cookie.split('; ').find(item => item.startsWith('immo_analytics='))?.split('=')[1];
  return value === 'allow' || value === 'decline' ? value : null;
}

export function AnalyticsChoice({ de, onAllow }: { de: boolean; onAllow?: () => void }) {
  const [choice, setChoice] = useState<Choice | null>();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (navigator.doNotTrack === '1' || ('globalPrivacyControl' in navigator && navigator.globalPrivacyControl) || ownDevice()) {
      setBlocked(true);
    } else {
      try { setChoice(readChoice()); } catch { setBlocked(true); }
    }
  }, []);

  function choose(value: Choice) {
    try {
      document.cookie = 'immo_analytics=' + value + '; Path=/; Max-Age=15552000; SameSite=Lax; Secure';
      if (readChoice() !== value) return setBlocked(true);
    } catch { return setBlocked(true); }
    setChoice(value);
    if (value === 'allow') onAllow?.();
  }

  const prompt = Boolean(onAllow);
  if (blocked) return prompt ? null : <p>{de ? 'Optionale Analyse ist in diesem Browser aus.' : 'Optional analytics are off in this browser.'}</p>;
  if (choice === undefined || (prompt && choice)) return null;
  const button = 'rounded-lg border border-[var(--rule)] min-h-11 px-4 font-medium hover:bg-[var(--p-surface)]';
  return <aside lang={de ? 'de-AT' : 'en'} aria-label={de ? 'Optionale Analyse' : 'Optional analytics'}
    className={prompt ? 'wrap flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-[var(--rule)] py-3 text-sm' : 'mt-4'}>
    {prompt && <p className="flex-1 basis-96 leading-relaxed">{de ? 'Dürfen wir mit PostHog EU messen, welche Seiten zu Inseraten führen? Du kannst deine Wahl jederzeit ändern.'
      : 'May we use PostHog EU to see which pages help people reach an ad? You can change your choice anytime.'}
      {' '}<a className="underline underline-offset-4" href={de ? '/legal?lang=de#analytics' : '/legal#analytics'}>{de ? 'Datenschutz' : 'Privacy'}</a></p>}
    {!prompt && <p role="status">{choice === 'allow' ? (de ? 'Analyse erlaubt' : 'Analytics allowed') :
      (de ? 'Analyse aus' : 'Analytics off')}</p>}
    <div className={`flex flex-wrap gap-2${prompt ? '' : ' mt-3'}`}>
      <button type="button" className={button} aria-pressed={choice === 'decline'} onClick={() => choose('decline')}>
        {de ? 'Ablehnen' : 'Decline'}</button>
      <button type="button" className={button} aria-pressed={choice === 'allow'} onClick={() => choose('allow')}>
        {de ? 'Erlauben' : 'Allow'}</button>
    </div>
  </aside>;
}
