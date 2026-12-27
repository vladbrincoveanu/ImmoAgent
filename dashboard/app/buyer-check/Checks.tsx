'use client';

import { useState } from 'react';
import { chargeLabels, compareCharges, comparisonInput, screenInput, screenPurchase } from '@/lib/buyer-check';
import { defaultLtv, eur, type financingParams } from '@/lib/financing';
import type { PurchaseFacts } from '@/lib/types';
import styles from './buyer.module.css';

type Listing = PurchaseFacts & { id: string; price: number | null };

export function Calculator({ listing, scenario }: { listing: Listing | null; scenario: ReturnType<typeof financingParams> }) {
  const [price, setPrice] = useState(String(listing?.price ?? ''));
  const [cap, setCap] = useState('');
  const [amount, setAmount] = useState(String(listing?.parking_eur ?? ''));
  const [terms, setTerms] = useState<string>(listing?.parking_treatment ?? 'none');
  const [ltv, setLtv] = useState(String(scenario.ltv ?? defaultLtv));
  const [fees, setFees] = useState(String(scenario.fees ?? ''));
  const [rate, setRate] = useState(String(scenario.rate));
  const [stated, setStated] = useState(String(listing?.stated_package_eur ?? ''));
  const input = screenInput.safeParse({
    advert: {
      headline_eur: Number(price), source: listing?.id ?? 'Manual entry', evidence_location: 'Price and description',
      observed_on: new Date().toISOString().slice(0, 10), possession: listing?.possession ?? 'unknown',
      stated_package_eur: stated ? Number(stated) : null,
      extras: terms === 'none' ? [] : [{ label: 'parking or extras', treatment: terms, price_eur: amount ? Number(amount) : null }],
    },
    property_cap_eur: Number(cap || price),
    financing: { ltv_pct: ltv ? Number(ltv) : null, fees_pct: fees ? Number(fees) : undefined, annual_rate_pct: rate ? Number(rate) : null },
  });
  const check = input.success && screenPurchase(input.data, listing ?? {});
  const plan = check && check.financing;
  const total = check && check.package_eur;
  const field = (label: string, value: string, set: (s: string) => void, percent = false) => <label>{label}
    <input type="number" min={percent ? 0 : 1} max={percent ? 100 : 100000000} step={percent ? 0.01 : 1}
      value={value} onChange={event => set(event.target.value)} />
  </label>;
  return <section className={styles.row} aria-label="Purchase check">
    <div>
      <h2>Purchase price</h2>
      <p>{listing && <><a href={'/dashboard/listings/' + listing.id}>View listing</a> · </>}
        Check the ad for required extras. Enter whole euros before fees.</p>
      <div className={styles.fields}>
        {field('Asking price (€)', price, setPrice)}
        {field('Your limit (€)', cap, setCap)}
        <label>Parking or other extras<select value={terms} onChange={event => setTerms(event.target.value)}>
          <option value="none">None identified</option><option value="required_extra">Required, costs extra</option>
          <option value="optional">Optional</option><option value="included">Already included</option>
          <option value="unclear">Unclear</option>
        </select></label>
        {terms !== 'none' && field('Extras (€)', amount, setAmount)}
        {field('Stated package, if given (€)', stated, setStated)}
      </div>
      <h3>Loan assumptions</h3>
      <div className={styles.fields}>
        {field('Financed (%)', ltv, setLtv, true)}
        {field('Fees override (%) ', fees, setFees, true)}
        {field('Annual interest (%)', rate, setRate, true)}
      </div>
    </div>
    <div className={styles.receipt} aria-live="polite">
      <h2>Package before fees</h2>
      <strong>{total ? eur(total) : 'To confirm'}</strong>
      {check && total && cap && <p>{check.over_cap_by_eur ? eur(check.over_cap_by_eur) + ' over your limit' : 'Within your stated limit before fees'}</p>}
      {plan && <dl>
        <div><dt>Down payment</dt><dd>{eur(plan.down_payment_eur)}</dd></div>
        <div><dt>Estimated fees</dt><dd>{eur(plan.estimated_fees_eur)}</dd></div>
        <div><dt>Cash needed</dt><dd>{eur(plan.cash_needed_eur)}</dd></div>
        <div><dt>{listing ? "Monthly incl. building costs and reserve" : "Loan payment / month"}</dt><dd>{eur(plan.monthly_total_eur)}</dd></div>
      </dl>}
      {!check && <p>{price ? 'Check the amounts and percentages. Enter whole euros and rates between 0 and 100.' : 'Enter an asking price to estimate cash and monthly loan payments.'}</p>}
      {check && check.follow_up.map(item => <p key={item}>{item}</p>)}
      {listing?.leasehold_disclosed && <p>Check the lease on the land and the ground rent.</p>}
      {plan && <p>Illustration over {plan.years} years, assuming financing on the whole package. {listing ? "Missing monthly costs are estimated." : "Building charges are separate."}</p>}
    </div>
  </section>;
}

const cents = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
export function Comparison() {
  const [result, setResult] = useState<ReturnType<typeof compareCharges>>();
  const [invalid, setInvalid] = useState(false);
  return <section>
    <h2>Compare monthly charges</h2>
    <p>Enter figures from two pages. Use a code for the flat, such as A. Your entries stay in this tab.</p>
    <form method="post" onChange={() => { setResult(undefined); setInvalid(false); }} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const entry = (i: number) => ({
        unit_reference: data.get('unit' + i), source_and_page: data.get('ref' + i), basis: data.get('basis' + i),
        month: data.get('month' + i), amount_cents: Math.round(Number(data.get('amount' + i)) * 100),
      });
      const parsed = comparisonInput.safeParse({ first: entry(0), second: entry(1), same_inclusions: data.has('same') });
      if (parsed.success) setResult(compareCharges(parsed.data));
      else setInvalid(true);
    }}>
      <div className={styles.pair}>{['First document', 'Second document'].map((name, i) => <fieldset key={name}>
        <legend>{name}</legend>
        <div className={styles.fields}>
          <label>Document and page<input name={'ref' + i} placeholder={i ? 'Vorschreibung p. 1' : 'Exposé p. 3'} required maxLength={160} /></label>
          <label>Flat code<input name={'unit' + i} required maxLength={24} /></label>
          <label>Month<input name={'month' + i} type="month" required /></label>
          <label>Amount (€)<input type="number" name={'amount' + i} min={0} step="0.01" required /></label>
          <label>What it covers<select name={'basis' + i} defaultValue="unknown">
            {Object.entries(chargeLabels).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
          </select></label>
        </div>
      </fieldset>)}</div>
      <label className={styles.tick}><input type="checkbox" name="same" />I checked that both totals include the same items.</label>
      <button>Compare figures</button>
      <div role="status">
        {invalid && <p>Include a page number in each reference and check both months and amounts.</p>}
        {result && (result.second_minus_first_cents === null ? <p>{result.issues.join(' ')}</p> : <p>
          {result.first.source_and_page} · {cents.format(result.first.amount_cents / 100)}<br />
          {result.second.source_and_page} · {cents.format(result.second.amount_cents / 100)}<br />
          <strong>Monthly difference {cents.format(result.second_minus_first_cents / 100)}</strong> (second minus first)
        </p>)}
      </div>
    </form>
  </section>;
}

const requirements = {
  owner_occupier: 'I plan to live in the flat.',
  viewed: 'I’ve viewed the apartment in Vienna.',
  documents: 'I have an exposé and a cost statement or building record.',
  offer_soon: 'I’m considering an offer in the next two weeks.',
  contact: 'Immo-Wien may email me about this review pilot.',
};
export function Pilot() {
  const [state, setState] = useState<'ready' | 'pending' | 'sent' | 'failed'>('ready');
  return <form method="post" onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setState('pending');
    try {
      const flags = Object.fromEntries(Object.keys(requirements).map(key => [key, data.has(key)]));
      const res = await fetch('/api/buyer-check/interest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: data.get('email'), ...flags }) });
      setState(res.ok ? 'sent' : 'failed');
    } catch { setState('failed'); }
  }}>
    {state !== 'sent' && <>
      <label>Email for the pilot<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
      {Object.entries(requirements).map(([key, text]) =>
        <label key={key} className={styles.tick}><input type="checkbox" name={key} required />{text}</label>)}
      <button disabled={state === 'pending'}>Register interest</button>{' '}<a href="/legal">Privacy</a>
    </>}
    <p role="status">{state === 'sent' ? 'Interest registered. No payment or documents are due.'
      : state === 'failed' ? 'Couldn’t register your interest. Please try again.' : ''}</p>
  </form>;
}
