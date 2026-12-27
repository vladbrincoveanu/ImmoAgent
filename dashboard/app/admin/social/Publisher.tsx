'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useProfileMarker } from '@/components/AccountStatus';
import { channels, labels, maxImageBytes, type Channel, type Connection, type Post } from '@/lib/social/types';
import example from '@/lib/social/example.json';
import s from './social.module.css';

const sample = '/social/vienna-de-2026-12-13.jpg';
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const guide = 'https://github.com/vladbrincoveanu/ImmoAgent/blob/main/docs/marketing/instagram-reddit.md';
const image = (post: Post) => '/api/admin/social?image=' + post._id + '&v=' + post.version;
const time = (ms: number) => new Date(ms).toLocaleString('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Vienna',
}) + ' Vienna';
const state = { draft: 'Draft', scheduled: 'Scheduled', published: 'Published', processing: 'Preparing image',
  sending: 'Sending', failed: 'Failed', uncertain: 'Check channel' };

type Props = { initial: Channel; marker: string; accounts: Record<Channel, Connection>; posts: Post[]; scheduled: boolean };

export function Publisher({ initial, marker, accounts, posts, scheduled }: Props) {
  const router = useRouter();
  const [selected, select] = useState('');
  const [channel, choose] = useState<Channel>(initial);
  const [editing, edit] = useState<Post>();
  const dirty = useRef(false);
  const [pending, setPending] = useState(false);
  const [refreshing, transition] = useTransition();
  const [error, fail] = useState('');
  const disabled = useProfileMarker() !== marker || pending || refreshing;
  const post = posts.find(p => p._id === selected);
  const account = accounts[channel];
  const editor = useRef<HTMLDivElement>(null);

  function discard() {
    if (dirty.current && !window.confirm('Discard your unsaved edits?')) return false;
    dirty.current = false;
    return true;
  }

  function open(channel: Channel, id = '') {
    if (!discard()) return;
    select(id);
    choose(channel);
    edit(undefined);
    fail('');
    editor.current?.scrollIntoView({ block: 'nearest' });
  }

  async function submit(form: FormData) {
    setPending(true);
    fail('');
    try {
      if (form.get('image') === 'example') {
        const response = await fetch(sample);
        if (!response.ok) throw new Error();
        form.set('image', await response.blob(), 'vienna.jpg');
      }
      const res = await fetch('/api/admin/social', { method: 'POST', headers: { 'X-Immo-Profile': marker }, body: form });
      if (!res.ok) fail((await res.json()).error);
      else {
        dirty.current = false;
        select(String(form.get('id')));
        edit(undefined);
      }
    } catch { fail('Refresh to check whether the action went through.'); }
    finally {
      transition(() => router.refresh());
      setPending(false);
    }
  }

  function run(action: string, due?: number) {
    if (!post) return;
    const form = new FormData();
    form.set('action', action);
    form.set('account', account.user || '');
    form.set('id', post._id);
    form.set('version', String(post.version));
    if (due) form.set('due', String(due));
    void submit(form);
  }

  return <>
    <div className={s.bar}>
      <div className={s.tabs} aria-label="Channel">
        {channels.map(c => <button key={c} disabled={disabled} aria-pressed={channel === c}
          onClick={() => { if (c !== channel) open(c); }}>{labels[c]}</button>)}
      </div>
      <form className={s.row} onSubmit={e => { if (!discard()) e.preventDefault(); }} method="post" action={'/api/admin/social/' + channel}>
        <input type="hidden" name="profile" value={marker} />
        {account.name && <><strong>{channel === 'instagram' ? '@' : 'u/'}{account.name}</strong>
          <input type="hidden" name="user" value={account.user} /></>}
        {account.enabled ? <button disabled={disabled} className={s.link} name="action" value={account.user ? 'disconnect' : 'connect'}>
          {account.user ? 'Disconnect' : 'Connect ' + (channel === 'instagram' ? 'Instagram' : 'Reddit')}
        </button> : <a href={guide} target="_blank" rel="noreferrer">Account setup ↗</a>}
      </form>
    </div>

    <div ref={editor} onChange={() => { if (editing || !post) dirty.current = true; }}>
      {!post || editing ? <Composer key={channel + selected} channel={channel} current={editing} discard={discard}
        onSave={submit} disabled={disabled} startExample={!posts.length} cancel={() => { if (discard()) edit(undefined); }} /> :
        <section className={s.columns}>
          <div>
            <div className={s.bar}>
              <h2>{state[post.status]}</h2>
              <button className={s.link} disabled={disabled} onClick={() => open(channel)}>New post</button>
            </div>
            {post.status === 'draft' ? <>
              <p>{account.name ? 'Ready for ' + labels[channel] + ' as ' + account.name + '.' :
                'Connect ' + labels[channel] + ' to publish. You can still edit or copy this draft.'}</p>
              <div className={s.row}>
                <button className={s.primary} disabled={disabled || !account.user} onClick={() => run('publish')}>Publish now</button>
                <button className={s.link} disabled={disabled} onClick={() => edit(post)}>Edit draft</button>
              </div>
              {scheduled && account.user ? <form key={post._id} className={s.schedule} onSubmit={event => {
                event.preventDefault();
                const date = new FormData(event.currentTarget).get('date');
                void run('schedule', new Date(String(date)).getTime());
              }}>
                <label>Schedule in your device’s time zone<input required type="datetime-local" name="date" /></label>
                <button className={s.outline} disabled={disabled}>Schedule post</button>
              </form> : !scheduled && <p><a href={guide + '#scheduling'} target="_blank" rel="noreferrer">Set up scheduling ↗</a></p>}
            </> : <>
              <p>{post.name} · {time(post.status === 'scheduled' ? post.due! : post.updated)}</p>
              {post.message && <p role="alert">{post.message}</p>}
              {post.status === 'sending' && <p>Refresh to check delivery. If this persists, check the channel before posting again.</p>}
              {post.status === 'processing' && <button className={s.primary} disabled={disabled}
                onClick={() => run('finish')}>Check and publish after {time(post.due!)}</button>}
              {['scheduled', 'processing', 'failed'].includes(post.status) &&
                <button className={s.link} disabled={disabled} onClick={() => run('cancel')}>
                  {post.status === 'scheduled' ? 'Cancel schedule' : 'Return to draft'}</button>}
              {post.status === 'published' && <>
                <p>Post ID {post.remoteId}</p>
                {post.stats && <p>{channel === 'instagram' ? 'Likes ' + (post.stats.likes ?? '—') : 'Score ' + (post.stats.score ?? '—')}
                  {' · Comments '}{post.stats.comments ?? '—'}</p>}
                <div className={s.row}>
                  <button className={s.outline} disabled={disabled} onClick={() => run('metrics')}>Refresh engagement</button>
                  {post.stats?.url && <a href={post.stats.url} target="_blank" rel="noreferrer">View post ↗</a>}
                </div>
              </>}
            </>}
          </div>
          <article className={s.review}>
            {post.alt && <a href={image(post)} download="immo-wien.jpg"><img src={image(post)} alt={post.alt} /></a>}
            {post.title && <h3>{post.title}</h3>}
            <div>{post.text}</div>
            {post.alt && <p>Alt text · {post.alt}</p>}
          </article>
        </section>}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className={s.bar}>
      <h2>Posts</h2>
      <button className={s.link} disabled={disabled} onClick={() => transition(() => router.refresh())}>Refresh posts</button>
    </div>
    {!posts.length && <p>Saved drafts and scheduled posts will appear here.</p>}
    {posts.map(p => <button key={p._id} className={s.item} disabled={disabled} onClick={() => open(p.channel, p._id)}>
      <strong>{labels[p.channel]}</strong>
      <span>{p.title || p.text}</span>
      <span>{state[p.status]} · {time(p.status === 'scheduled' ? p.due! : p.updated)}</span>
    </button>)}
  </>;
}

function Composer({ channel, current, onSave, disabled, startExample, cancel, discard }: {
  channel: Channel; current?: Post; onSave: (form: FormData) => void; disabled: boolean; startExample: boolean; cancel: () => void; discard: () => boolean;
}) {
  const instagram = channel === 'instagram';
  const [useSample, setSample] = useState(startExample);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<'loading' | 'ready' | 'invalid'>('loading');
  const canvas = useRef<HTMLCanvasElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const id = useRef('');
  const template = useSample ? example[channel] : undefined;
  const existingImage = current ? image(current) : useSample ? sample : '';
  const fileError = file && (file.size > maxImageBytes ? 'Choose an image up to 4 MB.' :
    !photoTypes.includes(file.type) || preview === 'invalid' ? 'Choose a readable JPEG, PNG or WebP.' : '');
  const canSave = !instagram || (file ? !fileError && preview === 'ready' : Boolean(existingImage));
  useEffect(() => {
    const target = canvas.current;
    if (!file || fileError || !target) return;
    // Draw only decoded pixels. Never give an unverified upload a navigable URL.
    let active = true;
    createImageBitmap(file).then(bitmap => {
      try {
        if (!active) return;
        const scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
        target.width = Math.round(bitmap.width * scale);
        target.height = Math.round(bitmap.height * scale);
        target.getContext('2d')!.drawImage(bitmap, 0, 0, target.width, target.height);
        setPreview('ready');
      } finally { bitmap.close(); }
    }).catch(() => { if (active) setPreview('invalid'); });
    return () => { active = false; };
  }, [file, fileError]);
  return <form className={s.columns} onSubmit={e => {
    e.preventDefault();
    if (!canSave) return;
    const data = new FormData(e.currentTarget);
    id.current ||= current?._id ?? crypto.randomUUID();
    data.set('id', id.current);
    data.set('version', String(current?.version ?? 0));
    data.set('action', 'save');
    data.set('channel', channel);
    if (file) data.set('image', file);
    else if (instagram && useSample) data.set('image', 'example');
    void onSave(data);
  }}>
    <div>
      <div className={s.bar}>
        <h2>{current ? 'Edit draft' : useSample ? 'Vienna example' : 'New post'}</h2>
        {current ? <button type="button" disabled={disabled} className={s.link} onClick={cancel}>Cancel edit</button> :
          <button type="button" disabled={disabled} className={s.link} onClick={() => {
            if (!discard()) return;
            setSample(!useSample);
            setFile(undefined);
            if (fileInput.current) fileInput.current.value = '';
          }}>{useSample ? 'Start blank' : 'Load example'}</button>}
      </div>
      <fieldset key={String(useSample)} disabled={disabled}>
        {!instagram && <label>Post title<input name="title" required maxLength={300}
          defaultValue={current?.title ?? (useSample ? example.reddit.title : '')} /></label>}
        <label>{instagram ? 'Caption' : 'Post text'}<textarea rows={instagram ? 8 : 12} required name="text"
          maxLength={instagram ? 2200 : 40000} defaultValue={current?.text ?? template?.text} /></label>
        {instagram && <label>Alt text<textarea name="alt" required maxLength={1000} rows={3}
          defaultValue={current?.alt ?? (useSample ? example.instagram.alt : '')} /></label>}
        <button className={s.primary} disabled={!canSave}>Save draft</button>
      </fieldset>
      <p>Review the saved draft before publishing.</p>
    </div>
    {instagram ? <div className={s.upload}>
      {file ? <canvas ref={canvas} hidden={preview !== 'ready'} role="img" aria-label="Selected Instagram image" /> :
        existingImage && <img src={existingImage} alt="Selected Instagram image" />}
      {fileError && <p role="alert">{fileError}</p>}
      <label>{file || existingImage ? 'Replace image' : 'Choose image'}<input ref={fileInput} type="file" accept={photoTypes.join(',')}
        disabled={disabled} onChange={event => {
          setPreview('loading');
          setFile(event.target.files?.[0]);
        }} /></label>
      <p>JPEG, PNG or WebP up to 4 MB. Use 4∶5 for a portrait.</p>
    </div> : <aside><h3>r/ImmoWien</h3>
      <p>Share a question or a housing cost comparison. Date the figures, explain your connection to Immo-Wien and leave out personal details.</p>
      <a href="https://www.reddit.com/r/ImmoWien/new/" target="_blank" rel="noreferrer">Check recent posts and rules ↗</a></aside>}
  </form>;
}
