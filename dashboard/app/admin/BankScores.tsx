'use client';

import { useState } from 'react';
import { useProfileMarker } from '@/components/AccountStatus';

type Result = { dry_run: boolean; total: number; updated: number; failed: number };

export function BankScores({ marker }: { marker: string }) {
  const [result, setResult] = useState<Result>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const disabled = useProfileMarker() !== marker || pending;
  const batch = result?.dry_run ? result.updated : 0;

  async function run(preview: boolean) {
    setPending(true);
    setError('');
    try {
      const params = new URLSearchParams({ dry_run: String(preview), limit: String(preview ? 100 : batch) });
      const res = await fetch('/api/admin/backfill-bank-score?' + params, {
        method: 'POST', headers: { 'X-Immo-Profile': marker },
      });
      if (!res.ok) throw new Error();
      setResult(await res.json());
    } catch {
      setResult(undefined);
      setError('Couldn’t confirm the result. Check your sign-in and preview again.');
    } finally { setPending(false); }
  }

  return <section>
    <h2>Bank scores</h2>
    <p>Fill in missing scores for up to 100 listings at a time. Previewing leaves all listings unchanged.</p>
    <div role="status">
      {result && <p>{result.dry_run
        ? result.total ? `${result.total} ${result.total === 1 ? 'listing needs' : 'listings need'} a score.` : 'All listings have a score.'
        : `Updated ${result.updated} ${result.updated === 1 ? 'listing' : 'listings'}.`}
        {result.failed > 0 && ` Couldn’t process ${result.failed}.`}</p>}
      {error && <p>{error}</p>}
    </div>
    {batch > 0 ? <>
      <button className="beta-button" disabled={disabled} onClick={() => run(false)}>Update {batch} {batch === 1 ? 'listing' : 'listings'}</button>
      {' '}<button className="beta-link" disabled={pending} onClick={() => setResult(undefined)}>Cancel</button>
    </> : <button className="beta-button" disabled={disabled} onClick={() => run(true)}>Preview missing scores</button>}
  </section>;
}
