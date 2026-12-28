'use client';

import { useEffect, useRef, useState } from 'react';
import { caption, type Comparison, type Story } from '@/lib/social/stories';
import { maxVideoBytes, videoPartBytes, type Post } from '@/lib/social/types';
import s from './social.module.css';

export const preview = (post: Post) => '/api/admin/social?video=' + post._id;

export async function upload(file: File, send: (data: FormData) => Promise<void>) {
  const id = crypto.randomUUID();
  for (let offset = 0; offset < file.size; offset += videoPartBytes) {
    const part = new FormData();
    part.set('action', 'upload');
    part.set('id', id);
    part.set('offset', String(offset));
    part.set('total', String(file.size));
    part.set('part', file.slice(offset, offset + videoPartBytes));
    await send(part);
  }
  return id;
}

async function currentComparison(signal: AbortSignal): Promise<Comparison> {
  const res = await fetch('/api/admin/social?comparison', { cache: 'no-store', signal });
  if (res.status === 404) throw new Error((await res.json()).error);
  if (!res.ok) throw new Error('Could not load the current price report. Refresh and try again.');
  return res.json();
}

type Props = {
  channel: 'instagram' | 'tiktok'; current?: Post; disabled: boolean;
  onSave: (data: FormData) => void; onDirty: () => void; cancel: () => void;
};

export function VideoComposer({ channel, current, onSave, onDirty, disabled, cancel }: Props) {
  const [file, setFile] = useState<File>();
  const [url, setUrl] = useState('');
  const [text, setText] = useState(current?.text ?? '');
  const [mode, setMode] = useState<'flat' | 'ride'>('flat');
  const [story, setStory] = useState<Story>();
  const [ready, setReady] = useState(false);
  const [error, fail] = useState('');
  const [progress, setProgress] = useState<number>();
  const controller = useRef<AbortController>();
  const input = useRef<HTMLInputElement>(null);
  const id = useRef('');
  const busy = progress !== undefined;
  const src = current ? preview(current) : url;
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!file) return;
    const source = URL.createObjectURL(new Blob([file], { type: 'video/mp4' }));
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);

  function select(file?: File, generated?: Story) {
    setReady(false);
    setStory(undefined);
    setUrl('');
    setFile(undefined);
    if (!file || file.size > maxVideoBytes || !file.size) {
      fail('Choose an MP4 up to 16 MB.');
      return;
    }
    fail('');
    setFile(file);
    if (!generated && story && text === caption(story)) setText('');
    if (generated) {
      setStory(generated);
      setText(caption(generated));
      onDirty();
    }
  }

  async function generate(form: FormData) {
    if (text.trim() && !window.confirm('Replace the current caption with one for this video?')) return;
    const { signal } = controller.current = new AbortController();
    fail('');
    setProgress(0);
    try {
      const data: Story = mode === 'flat' ? await currentComparison(signal) : {
        mode, minutes: Number(form.get('minutes')), days: Number(form.get('days')), extra: 'Ein Zimmer mehr',
      };
      const { encode } = await import('./studio/encode');
      const movie = await encode(data, setProgress, signal);
      if (input.current) input.current.value = '';
      select(movie, data);
    } catch (e) {
      if (!signal.aborted) fail(e instanceof Error ? e.message : 'Could not generate the video.');
    } finally { setProgress(undefined); }
  }

  return <section className={s.columns}>
    <div>
      <div className={s.bar}>
        <h2>{channel === 'instagram' ? 'Instagram Reel' : 'TikTok video'}</h2>
        {current && <button className={s.link} disabled={disabled} onClick={cancel}>Cancel edit</button>}
      </div>
      {!current && <form onSubmit={event => {
        event.preventDefault();
        void generate(new FormData(event.currentTarget));
      }}>
        <fieldset disabled={disabled || busy}>
          <div className={s.tabs}>
            <button type="button" aria-pressed={mode === 'flat'} onClick={() => setMode('flat')}>Compare districts</button>
            <button type="button" aria-pressed={mode === 'ride'} onClick={() => setMode('ride')}>Commute time</button>
          </div>
          {mode === 'flat' ? <p>Compare the space you get for one asking price in three Vienna districts using the latest price cuts.</p> :
            <div className={s.inputs}>
              <label>Extra minutes each way<input type="number" name="minutes" min={1} max={60} defaultValue={20} required /></label>
              <label>Office days per week<input type="number" name="days" min={1} max={7} defaultValue={5} required /></label>
            </div>}
          <button className={s.outline}>Generate video and caption</button>
        </fieldset>
        {busy && <div className={s.row}>
          <progress aria-label="Video generation" max={100} value={progress} />
          <span role="status">{progress}%</span>
          <button type="button" className={s.link} onClick={() => controller.current?.abort()}>Stop</button>
        </div>}
      </form>}
      <form className={s.caption} onSubmit={event => {
        event.preventDefault();
        if (!ready || busy || (!file && !current?.video)) return;
        id.current ||= current?._id ?? crypto.randomUUID();
        const data = new FormData(event.currentTarget);
        data.set('action', 'save');
        data.set('id', id.current);
        data.set('channel', channel);
        data.set('version', String(current?.version ?? 0));
        if (file) data.set('movie', file);
        else data.set('video', current!.video!);
        onSave(data);
      }}>
        <label>Caption<textarea rows={7} name="text" required maxLength={2200} value={text}
          disabled={disabled || busy} onChange={event => setText(event.target.value)} /></label>
        <button className={s.primary} disabled={disabled || busy || !ready || !text.trim()}>Save draft</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <p>Review the saved draft before publishing. You can reuse the same clip on the other channel.</p>
    </div>
    <div className={s.upload}>
      {src ? <video key={src} src={src} controls playsInline aria-label="Video preview"
        onLoadedMetadata={event => {
          const el = event.currentTarget;
          if (!el.videoWidth || !el.videoHeight) fail('Choose an MP4 with a video track.');
          else setReady(true);
        }}
        onError={() => { setReady(false); fail('Could not play this video. Check the H.264 MP4 or refresh.'); }} /> :
        <p>Generate a 16-second vertical video with German text and sound effects, or upload your own.</p>}
      {!current && <>
        <label>{src ? 'Replace with MP4' : 'Upload MP4'}<input type="file" ref={input} accept="video/mp4"
          disabled={disabled || busy} onChange={event => select(event.target.files?.[0])} /></label>
        <p>H.264 up to 16 MB. Use 1080 × 1920 for a full-screen portrait.</p>
      </>}
      {story?.mode === 'flat' && <>
        <p>Check the three listings before saving.</p>
        <div className={s.row}>{story.list.map(home =>
          <a key={home.id} target="_blank" rel="noreferrer" href={'/dashboard/listings/' + encodeURIComponent(home.id)}>
            {home.no}. · {home.source} ↗</a>)}</div>
      </>}
    </div>
  </section>;
}
