import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getDb } from '@/lib/mongodb';
import { adminMarker } from '@/lib/user';
import { connection } from '@/lib/social/accounts';
import { listPosts, scheduler } from '@/lib/social/queue';
import { Publisher } from './Publisher';
import styles from './social.module.css';

export const metadata = { title: 'Social posts', robots: { index: false, follow: false } };

export default async function SocialPage({ searchParams }: { searchParams: Promise<{ connection?: string; channel?: string }> }) {
  const session = await cookies();
  const db = getDb();
  const marker = db && await adminMarker(db, session);
  if (!db || !marker) redirect('/account');
  const [instagram, reddit, tiktok, posts, params] = await Promise.all([
    connection(db, 'instagram'), connection(db, 'reddit'), connection(db, 'tiktok'), listPosts(db), searchParams,
  ]);
  return <main className={'wrap ' + styles.page} id="top">
    <a href="/admin">← Admin tools</a>
    <h1>Social posts</h1>
    {params.connection === 'failed' && <p role="alert">Couldn’t connect. Check the account and publishing permissions.</p>}
    {params.connection === 'connected' && <p role="status">Account connected. Review the destination before publishing.</p>}
    {params.connection === 'removed' && <p role="status">Account disconnected.</p>}
    <Publisher initial={params.channel === 'reddit' || params.channel === 'tiktok' ? params.channel : 'instagram'} marker={marker} accounts={{ instagram, reddit, tiktok }} posts={posts} scheduled={scheduler()} />
  </main>;
}
