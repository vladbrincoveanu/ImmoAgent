'use client';

import dynamic from 'next/dynamic';
import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react';
import { displayDistance } from '@/components/TransitDistances';
import { districts } from '@/lib/district-names';
import {
  airRange, assess, cityMean, dates, groupKeys, groups, layers, profileKeys, profiles, total,
  type Assessment, type Kind, type Profile, type Zone,
} from '@/lib/location-score';
import type { SearchHit } from '@/lib/location-search';
import type { Coordinates } from '@/lib/types';
import { lookup } from './lookup';
import styles from './location.module.css';

const LocationMap = dynamic(() => import('./LocationMap'), { ssr: false,
  loading: () => <div className={styles.loading} role="status">Loading Vienna map…</div>,
});

export type Pin = Coordinates & { code: string; label?: string; precision?: SearchHit['precision'] };
const precisionLabels = { entrance: 'Registered entrance', street: 'Street estimate', district: 'District estimate' };

function district(code: string) {
  return districts[Number(code.slice(1, 3)) - 1];
}

export function LocationExplorer({ zones, example }: { zones: Zone[]; example: SearchHit }) {
  const [profile, setProfile] = useState<Profile>('Everyday');
  const [pin, setPin] = useState<Pin>(example);
  const [query, setQuery] = useState('');
  const [choices, setChoices] = useState<SearchHit[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState<{ kind: Kind }>();
  const request = useRef(0);
  const report = useRef<HTMLElement>(null);
  const map = useRef<HTMLElement>(null);
  const result = useMemo(() => assess(pin), [pin]);
  const score = total(result.scores, profile);
  const exact = pin.precision === 'entrance';

  const clearSearch = useCallback(() => {
    request.current++;
    setPending(false);
    setError('');
    setChoices([]);
  }, []);

  const select = useCallback((next: Pin) => {
    clearSearch();
    setPin(next);
    setQuery(next.label ?? '');
    setHighlight(undefined);
    report.current?.scrollTo(0, 0);
  }, [clearSearch]);

  async function search(event: FormEvent) {
    event.preventDefault();
    clearSearch();
    const id = request.current;
    setPending(true);
    try {
      const { matches, message } = await lookup(query);
      if (id !== request.current) return;
      if (!matches.length) setError('No registered entrance found. Try the street or Vienna postcode alone, or select a zone on the map.');
      else if (matches.length === 1 && !message) select(matches[0]);
      else {
        setError(message ?? '');
        setChoices(matches);
      }
    } catch {
      if (id === request.current) setError('Address lookup is unavailable. Try again or select a zone on the map.');
    } finally {
      if (id === request.current) setPending(false);
    }
  }

  return <main className={styles.page} id="top" tabIndex={-1}>
    <section className={styles.search}>
      <h1>Location score</h1>
      <form onSubmit={search} role="search">
        <input aria-label="Vienna address" placeholder="Vienna address or district" autoComplete="off"
          required maxLength={200} value={query} onChange={event => {
            clearSearch();
            setQuery(event.target.value);
          }} />
        <button type="submit" disabled={pending}>{pending ? 'Checking…' : 'Rate address'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {choices.length > 0 && <div className={styles.choices}>
        {!error && <p role="status">Which location?</p>}
        {choices.map(place => <button key={place.label} onClick={() => select(place)}>
          {place.label}{place.precision !== 'entrance' && <span> · {precisionLabels[place.precision]}</span>}
        </button>)}
      </div>}
      <div role="group" aria-label="Location profile" className={styles.profiles}>
        {profileKeys.map(name => <button key={name} aria-pressed={profile === name}
          onClick={() => setProfile(name)}>{name}</button>)}
      </div>
    </section>
    <section ref={map} aria-label="Vienna quality of life map" className={styles.map}>
      <LocationMap zones={zones} pin={pin} example={pin === example} result={result} score={score}
        profile={profile} select={select} highlight={highlight} />
    </section>
    <section ref={report} className={styles.report} aria-label="Location report">
      <div className={styles.summary} role="status">
        <div>
          <p>{pin === example ? 'Example address' : pin.precision ? precisionLabels[pin.precision] : 'Zone centre'} · {district(pin.code)}</p>
          <h2>{pin.label ?? pin.code + ' Wien'}</h2>
          <span>{profile} fit</span>
        </div>
        <div className={styles.value}><strong data-testid="location-score">{score}</strong> / 100</div>
      </div>
      {(pin.precision === 'street' || pin.precision === 'district') &&
        <p className={styles.note}>This score uses a central point in the {pin.precision === 'street' ? 'street or area' : 'district'}. Enter a house number for a more precise score.</p>}
      <div className={styles.key}><span>Score breakdown</span><span>Weight</span></div>
      {groupKeys.map(key => <details key={key} className={styles.factor}>
        <summary>
          <span>{groups[key].label}</span>
          <span className={styles.meter}><span style={{ width: result.scores[key] + '%' }} /></span>
          <strong>{result.scores[key]}</strong>
          <span>{profiles[profile][key]}%</span>
        </summary>
        {key === 'air' ? <AirReadings result={result} /> : <>
          {groups[key].kinds.map(k => <button className={styles.place} key={k}
            onClick={() => {
              setHighlight({ kind: k });
              map.current?.scrollIntoView({ block: 'nearest' });
            }}>
            <span><strong>{layers[k].label}</strong>{result.nearby[k].point.name}</span>
            <span>{displayDistance(result.nearby[k].distance_m, !exact)} ↗</span>
          </button>)}
          <p>Approximate straight-line distances. Select a place to locate it on the map.</p>
        </>}
      </details>)}
      <p className={styles.note}>Distances are straight lines. Walking routes, admission and service availability can differ.</p>
      {exact && <a className={styles.uber} target="_blank" rel="noopener noreferrer"
        href={'https://m.uber.com/?' + new URLSearchParams({
          pickup: JSON.stringify({ latitude: pin.lat, longitude: pin.lon }),
        })}>Check pickup in Uber ↗</a>}
      <Method zones={zones.length} />
    </section>
  </main>;
}

function AirReadings({ result: { no2, particles } }: { result: Assessment }) {
  return <div className={styles.readings}>
    <p>2025 station averages in µg/m³. Local air can differ.</p>
    <strong>NO₂ {no2.point.no2}</strong>
    <p>{no2.point.name} · {displayDistance(no2.distance_m, true)} away</p>
    <strong>PM2.5 {particles.point.pm25} · PM10 {particles.point.pm10}{particles.point.name === 'Stadlau' && '*'}</strong>
    <p>{particles.point.name} · {displayDistance(particles.distance_m, true)} away</p>
    {particles.point.name === 'Stadlau' && <p>* Reduced PM10 coverage at Stadlau.</p>}
    {(no2.distance_m >= airRange || particles.distance_m >= airRange) &&
      <p>Readings from 3 km or farther count as neutral.</p>}
    <a className="underline" target="_blank" rel="noopener noreferrer"
      href="https://www.wien.gv.at/umwelt/luft-messwerte">Current readings from Stadt Wien ↗</a>
  </div>;
}

function Method({ zones }: { zones: number }) {
  return <details className={styles.method}>
    <summary>How the score works & sources</summary>
    <p>Each of the {zones.toLocaleString('en-GB')} coloured zones has a registered entrance. We rate the centre of each
      hexagon on a 300 m grid. An exact search rates the registered entrance. Street and district estimates use a central point and can differ from a specific address.</p>
    <p>The profile sets the weights above. We average each group’s place scores, round to whole points,
      then take the weighted average out of 100. A 0% group is for reference only.</p>
    <p>A place scores 100 at zero distance and 50 at the distance below.
      The formula is 100 ÷ (1 + (distance ÷ reference)²). These are our preferences.</p>
    <dl>{groupKeys.flatMap(key => groups[key].kinds.map(k =>
      <div key={k}><dt>{layers[k].label}</dt><dd>{layers[k].half} m</dd></div>))}</dl>
    <p>Air averages the closest available NO₂ and PM2.5 station scores. Each gets 50 at Vienna’s 2025 mean
      ({cityMean.no2} and {cityMean.pm25} µg/m³), 100 at zero and 0 at twice the mean. The difference from 50
      fades linearly to zero at 3 km. PM10 is shown for context. Use these scores to compare areas, not to assess health risks.</p>
    <p>City data may miss places across the border. Taxi stands can have limited hours. Only opening Uber sends
      it your pickup coordinates. Immo-Wien has no live vehicle or wait-time data.</p>
    <p>Datenquelle: <a href="https://data.wien.gv.at/">Stadt Wien – data.wien.gv.at</a> · adapted addresses,
      services ({dates.places} and {dates.life}) and <a href="https://www.wien.gv.at/spezial/luftguetebericht/">Luftgütebericht 2025</a>.
      {' '}<a href="https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95">Wiener Linien</a> ·
      stops and lines ({dates.transit}). <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</p>
    <p>© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> ·
      {' '}<a href="/vienna-supermarkets.json" download>Supermarket extract</a> ({dates.markets}), ODbL.</p>
  </details>;
}
