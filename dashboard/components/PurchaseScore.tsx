import type { Ranking } from '@/lib/purchase-ranking';

const names: Record<string, string> = {
  metro: 'U-Bahn', school: 'Primary school', kindergarten: 'Kindergarten', supermarket: 'Supermarket',
  transit: 'Tram or bus', playground: 'Playground', park: 'Park', pharmacy: 'Pharmacy',
  traffic: 'Night traffic noise', air: 'Air pollution', flood: 'Flood exposure', rain: 'Heavy rain',
  industry: 'Industrial disturbance', nightlife: 'Nightlife noise',
};

export function points(n?: number | null) {
  return n == null ? 'pending' : String(Number(n.toFixed(2)));
}

export function ScoreSummary({ result }: { result: Ranking }) {
  const { verification, graetzl, value, access, surroundings } = result;
  return <div className="space-y-1 text-sm text-[var(--p-muted)]">
    <p className="font-medium text-[var(--p-ink)]">{graetzl ?? 'Grätzl unknown'}
      {access[0].minutes == null ? ' · U-Bahn walk unknown' : <> · {Math.max(1, Math.round(access[0].minutes))} min to U-Bahn</>}</p>
    <p>{result.pending > 0 ? Math.ceil(result.pending) + ' of 100 points not checked yet' : 'All active criteria assessed'}
      {' · '}{result.confidence} confidence</p>
    {verification && <p>{result.verified ? verification : 'Walks need a house number in the ad’s address'}</p>}
    {value.exceptional && <strong className="text-[var(--p-positive)]">Exceptional value · verify the asking price</strong>}
    {surroundings.warnings.filter(w => w.loss).map((w, i) =>
      <p key={i} className="font-medium text-[var(--p-action)]">{names[w.kind]} · {w.loss} point impact</p>)}
  </div>;
}

export function PurchaseScore({ result }: { result: Ranking }) {
  const { value, surroundings: env } = result;
  return <section aria-label="Score" className="my-4 space-y-3 rounded-xl border border-[var(--rule)] p-4 text-sm tabular-nums">
    <h3 className="text-lg font-medium">{value.points == null && !result.access.some(r => r.points != null)
      ? 'Not enough data to score' : (result.pending > 0 ? 'Provisional score ' : 'Score ') + Math.round(result.score) + ' / 100'}</h3>
    <ScoreSummary result={result} />
    <details>
    <summary className="cursor-pointer font-medium min-h-11 content-center">How this score is calculated</summary>
    <div className="space-y-3">
    <p>{points(result.earned)} of {points(result.assessed)} assessed · {result.fixed} of 25 neutral</p>
    <details>
      <summary className="cursor-pointer font-medium">Location · {points(result.location)} of 45</summary>
      <p className="my-2">Area · {points(result.preference)} of 15{result.preference != null && ' · same for every district'}</p>
      <p className="font-medium">Walks · {points(result.walking)} of 26</p>
      {result.access.map((route, i) => <div key={i} className="flex items-baseline justify-between gap-3 border-b border-[var(--rule)] py-2">
        <div>{names[route.kind]}{route.second && ' · alternative'}
          {route.name && <div className="text-[var(--p-muted)]">{route.name} · {points(route.minutes)} min
            {route.stepFree && ' · step-free route'}</div>}
          {(route.kind === 'kindergarten' || route.kind === 'playground') && !route.stepFree &&
            <div className="text-[var(--p-muted)]">Step-free access unknown</div>}</div>
        <span className="whitespace-nowrap">{points(route.points)} / {points(route.max)}</span>
      </div>)}
      <p className="my-2 text-xs">Estimated on mapped pedestrian routes{result.walkDate && ' · ' + result.walkDate}. Coverage varies. Check access and places with each school.</p>
      <p className="font-medium">Surroundings · {points(env.points)} of 4</p>
      <p>Quiet nights {points(env.quiet)} · Cleaner air {points(env.air)} · Block greenery {points(env.green)}</p>
      {env.evidence.map((e, i) => <p key={i}>{names[e.kind]} · {e.source} · {e.date}{e.modelled && ' · modelled'}</p>)}
      {env.warnings.filter(w => !w.loss).map((w, i) => <p key={i}>Check {names[w.kind].toLowerCase()}.</p>)}
      {env.lost > 0 && <p>Serious losses total {env.lost}. Already reflected in surroundings {points(env.lost - env.extra)}. Additional deduction {points(env.extra)}.</p>}
    </details>
    <details>
      <summary className="cursor-pointer font-medium">Value · {points(value.points)} of 30</summary>
      <p className="mt-2">{value.scope ? value.scope + ' comparison' : 'Insufficient comparable homes'} · {value.count} matches
        {value.projects ? ' in ' + value.projects + ' developments' : ''}</p>
      {value.median != null && <>
        <p>Value points compare homes with similar size, rooms and condition. The district price range is shown separately.</p>
        {!!value.adjustment && <p>Includes €{points(value.adjustment)} in documented additional costs.</p>}
        {value.unresolved && <p>Verify required work and compulsory costs.</p>}
        {(value.delta ?? 0) <= -15 && <p>Unusually low asking price. Verify the advertised terms.</p>}
      </>}
      {!!value.unknown.length && <p className="text-[var(--p-muted)]">Unknown details · {value.unknown.join(', ')}</p>}
    </details>
    <p className="text-xs text-[var(--p-muted)]">All homes receive 5 for energy, 2.5 for condition and 5 for other preferences while those categories are in development.</p>
    <p className="text-xs text-[var(--p-muted)]">APA · Stadt Wien, data.wien.gv.at (CC BY 4.0) · Wiener Linien · <a className="underline" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL)</p>
    </div>
    </details>
  </section>;
}
