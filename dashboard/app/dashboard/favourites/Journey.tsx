'use client';

import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { eur } from '@/lib/financing';
import { firstStep, phases, stepKinds, steps, timeline, today, type Step, type StepKind, type Track } from '@/lib/favourites';
import styles from './favourites.module.css';

const long = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const shortDay = (day: string) => long.format(new Date(day));

/** The steps towards a deal. The buyer records each one. Nothing here contacts an agent, a seller or a bank. */
export function Journey({ name, ad, gone, track, save }: { name: string; ad?: string; gone: boolean; track: Track; save: (track: Track) => void }) {
  const done = timeline(track);
  const now = done.at(-1);
  const info = now && steps[now.kind];
  const { next, then } = info ?? firstStep;
  const reached = new Set(done.map(step => steps[step.kind].phase));
  const more = useRef<HTMLDetailsElement>(null);
  const [kind, setKind] = useState<StepKind>(firstStep.then[0]);
  const [on, setOn] = useState('');
  const [amount, setAmount] = useState('');
  const field = useId();
  const record = (step: Omit<Step, 'at'>) => save({ ...track, steps: [...track.steps, { ...step, at: today() }] });
  const { amount: priced, future } = steps[kind];

  function choose(step: StepKind) {
    // A viewing needs its day and an offer its amount, so open the form for those.
    if (!steps[step].future && !(steps[step].amount && step !== 'signed' && step !== 'accepted')) return record({ kind: step, on: today() });
    flushSync(() => setKind(step)); // The amount field has to exist before it can take the focus.
    more.current!.open = true;
    document.getElementById(field + (steps[step].future ? 'on' : 'amount'))?.focus();
  }

  return <section className={styles.journey} aria-label="Progress">
    <ol className={styles.phases}>{phases.map(phase => <li key={phase} data-reached={reached.has(phase) || undefined}
      aria-current={info?.phase === phase ? 'step' : undefined}>
      {phase}<span className="sr-only">{reached.has(phase) ? ', recorded' : ', nothing recorded'}</span>
    </li>)}</ol>
    <p className={styles.status} role="status"><strong>{info?.label ?? 'Not contacted'}</strong>
      {now && <> · {shortDay(now.on)}{now.amount ? ' · ' + eur(now.amount) : ''}</>}</p>
    <p className={styles.next}>{gone && !now ? 'The ad is gone. If you were already in touch, record it here.' : next}</p>
    {(then.length > 0 || (ad && !now)) && <div className={styles.actions}>
      {ad && !now && <a className={styles.button} href={ad} data-provider target="_blank" rel="noopener noreferrer">Open original ad</a>}
      {then.length > 0 && <div role="group" aria-label={'Record a step for ' + name} className={styles.record}>
        <span aria-hidden="true">Record:</span>
        {(then as StepKind[]).map(step => <button key={step} type="button" className={styles.button} onClick={() => choose(step)}>{steps[step].label}</button>)}
      </div>}
    </div>}
    <details ref={more} className={styles.more}>
      <summary>{done.length ? `All steps (${done.length})` : 'Record another step'}</summary>
      {done.length > 0 && <ol className={styles.timeline}>{done.map((step, i) => <li key={i}>
        <span>{shortDay(step.on)}</span>
        <strong>{steps[step.kind].label}{step.amount ? ' · ' + eur(step.amount) : ''}</strong>
        <button type="button" aria-label={`Delete ${steps[step.kind].label}, ${shortDay(step.on)}`}
          onClick={() => save({ ...track, steps: track.steps.filter(other => other !== step) })}>Delete</button>
      </li>)}</ol>}
      <form className={styles.form} onSubmit={event => {
        event.preventDefault();
        record({ kind, on: on || today(), ...(priced && Number(amount) > 0 && { amount: Number(amount) }) });
        setOn('');
        setAmount('');
      }}>
        <label>Step<select value={kind} onChange={event => setKind(event.target.value as StepKind)}>
          {phases.map(phase => <optgroup key={phase} label={phase}>{stepKinds.filter(step => steps[step].phase === phase)
            .map(step => <option key={step} value={step}>{steps[step].label}</option>)}</optgroup>)}
          <option value="dropped">{steps.dropped.label}</option>
        </select></label>
        <label>Date<input id={field + 'on'} type="date" value={on || today()} max={future ? undefined : today()} required
          onChange={event => setOn(event.target.value)} /></label>
        {priced && <label>Amount in € (optional)<input id={field + 'amount'} type="number" inputMode="numeric" min={1} max={1e9} step={1} value={amount}
          onChange={event => setAmount(event.target.value)} /></label>}
        <button className={styles.button}>Record step</button>
      </form>
    </details>
  </section>;
}
