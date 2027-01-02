'use client';

import { useEffect, useState } from 'react';
import { detailKeys, details, energyClasses, photoLimit, sources, today, type Detail, type DetailKey, type DetailSource, type Track } from '@/lib/favourites';
import { addPhotos, homePhotos, removePhoto, type HomePhoto } from '@/lib/home-photos';
import { shortDay } from './Journey';
import styles from './favourites.module.css';

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 });
export type Advertised = Partial<Record<DetailKey, string | number | null>>;

function shown(key: DetailKey, value: string | number | null | undefined) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value;
  const { unit } = details[key];
  return unit === '€' ? '€' + number.format(value) : number.format(value) + (unit ? ' ' + unit : '');
}

/** Facts from an exposé or an agent, next to what the ad says. Each keeps its source, and the ad stays as it is. */
export function Details({ ad, track, save }: { ad: Advertised; track: Track; save: (track: Track) => void }) {
  const [key, setKey] = useState<DetailKey>('address');
  const recorded = detailKeys.flatMap(key => track.details[key] ? [[key, track.details[key]] as [DetailKey, Detail]] : []);
  const text = key === 'address' || key === 'energy_class';
  return <details className={styles.more}>
    <summary>Exposé details{recorded.length > 0 && ` (${recorded.length})`}</summary>
    <p className={styles.hint}>Copy facts from the exposé or the agent. They stay separate from the ad and don’t change its score or cost estimate.</p>
    {recorded.length > 0 && <div className={styles.scroll}><table>
      <thead><tr><th scope="col">Fact</th><th scope="col">In the ad</th><th scope="col">Your record</th><th scope="col">Source</th><td /></tr></thead>
      <tbody>{recorded.map(([key, { value, source, ref, on }]) => <tr key={key}>
        <th scope="row">{details[key].label}</th>
        <td>{shown(key, ad[key]) ?? 'Not stated'}</td>
        <td><strong>{shown(key, value)}</strong></td>
        <td>{sources[source]}{ref && ', ' + ref}<span>{shortDay(on)}</span></td>
        <td><button type="button" aria-label={'Delete ' + details[key].label} onClick={() => {
          const { [key]: _, ...rest } = track.details;
          save({ ...track, details: rest });
        }}>Delete</button></td>
      </tr>)}</tbody>
    </table></div>}
    <form className={styles.form} onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget, data = new FormData(form);
      const value = String(data.get('value')).trim(), ref = String(data.get('ref')).trim();
      if (!value) return;
      save({ ...track, details: { ...track.details, [key]: { value: text ? value : Number(value),
        source: data.get('source') as DetailSource, ...(ref && { ref }), on: today() } } });
      form.reset();
    }}>
      <label>Fact<select value={key} onChange={event => setKey(event.target.value as DetailKey)}>
        {detailKeys.map(key => <option key={key} value={key}>{details[key].label}</option>)}
      </select></label>
      <label key={key}>{details[key].unit ? `Value in ${details[key].unit}` : 'Value'}
        {key === 'energy_class' ? <select name="value">{energyClasses.map(grade => <option key={grade}>{grade}</option>)}</select>
          : key === 'address' ? <input name="value" maxLength={180} required autoComplete="off" />
            : <input name="value" type="number" inputMode="decimal" min={key === 'heating' ? .1 : 1} max={key === 'heating' ? 2000 : key === 'area' ? 1e5 : 1e9} step="any" required />}
      </label>
      <label>Source<select name="source">{Object.entries(sources).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Page (optional)<input name="ref" maxLength={40} placeholder="p. 2" autoComplete="off" /></label>
      <button className={styles.button}>Save detail</button>
    </form>
  </details>;
}

/** Pictures from the exposé. The browser keeps them. They never reach our server. */
export function Photos({ id, name, count, onCount }: { id: string; name: string; count: number; onCount: (count: number) => void }) {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<(HomePhoto & { url: string })[]>([]);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ busy?: true; problem?: string }>({});
  useEffect(() => {
    if (!open) return;
    let urls: string[] = [], stopped = false;
    homePhotos(id).then(found => {
      if (stopped) return;
      urls = found.map(photo => URL.createObjectURL(photo.image));
      setPhotos(found.map((photo, i) => ({ ...photo, url: urls[i] })));
      onCount(found.length);
    }).catch(() => setState({ problem: 'This browser doesn’t allow photo storage here. A private window often blocks it.' }));
    return () => { stopped = true; urls.forEach(url => URL.revokeObjectURL(url)); };
    // `onCount` only mirrors the result. A new copy of it must not read the photos again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, open, revision]);

  async function add(files: File[]) {
    const room = photoLimit - photos.length;
    setState({ busy: true });
    try {
      const unreadable = await addPhotos(id, files.slice(0, room));
      setState({ problem: [unreadable.length && `Couldn’t read ${unreadable.join(', ')}. Use JPEG, PNG or WebP.`,
        files.length > room && `You can keep ${photoLimit} photos for each home.`].filter(Boolean).join(' ') || undefined });
    } catch { setState({ problem: 'Couldn’t save the photos. This browser may be out of space.' }); }
    setRevision(value => value + 1);
  }

  return <details className={styles.more} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Your photos{count > 0 && ` (${count})`}</summary>
    <p className={styles.hint}>Add pictures from the exposé or a viewing. They stay in this browser and are never uploaded, so nobody you share the list with sees them.
      Clearing your browser data deletes them. Keep the originals.</p>
    {photos.length > 0 && <ul className={styles.photos}>{photos.map((photo, i) => <li key={photo.key}>
      <a href={photo.url} target="_blank"><img src={photo.url} alt={`Your photo ${i + 1} of ${name}`} /></a>
      <button type="button" aria-label={`Delete photo ${i + 1}`} onClick={() => removePhoto(photo.key).then(() => setRevision(value => value + 1),
        () => setState({ problem: 'Couldn’t delete the photo. Try again.' }))}>Delete</button>
    </li>)}</ul>}
    {photos.length < photoLimit && <label className={styles.button} data-busy={state.busy}>{state.busy ? 'Adding…' : 'Add photos'}
      <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" multiple disabled={state.busy}
        onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ''; if (files.length) void add(files); }} />
    </label>}
    {state.problem && <p role="alert">{state.problem}</p>}
  </details>;
}
