import { randomBytes, randomUUID } from 'node:crypto';
import { type Binary, MongoClient } from 'mongodb';
import { expect, test } from '@playwright/test';
import { access, connect } from '../lib/social/accounts';
import { act, deliver, readVideo } from '../lib/social/queue';
import { videoPartBytes, type Post } from '../lib/social/types';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';

function form(action: string, id: string, version: number, fields: Record<string, string> = {}) {
  const data = new FormData();
  for (const [k, v] of Object.entries({ action, id, version: String(version), ...fields })) data.set(k, v);
  return data;
}

function box(type: string, data: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length + 8);
  header.write(type, 4);
  return Buffer.concat([header, data]);
}

test('two drafts share one sealed upload and a TikTok status outage never resubmits an approved video', async () => {
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri, { monitorCommands: true });
  let downloaded = 0;
  client.on('commandSucceeded', event => {
    if (event.commandName !== 'find') return;
    const { cursor } = event.reply as { cursor: { ns: string; firstBatch: { parts?: Binary[] }[] } };
    if (!cursor.ns.endsWith('.social_videos')) return;
    for (const clip of cursor.firstBatch) {
      for (const part of clip.parts ?? []) downloaded += part.length();
    }
  });
  const db = client.db('video_test_' + randomBytes(8).toString('hex'));
  const jobs = db.collection<Post & { keyUntil?: number }>('social_posts');
  const id = randomUUID(), video = randomUUID(), reel = randomUUID();
  const original = process.env, fetch = global.fetch;
  process.env = { ...original, SOCIAL_TOKEN_KEY: randomBytes(32).toString('hex'), TIKTOK_CLIENT_ID: 'app',
    TIKTOK_AUTH_URL: 'https://www.tiktok.com/consent', TIKTOK_CLIENT_SECRET: 'test-secret', SOCIAL_CRON_SECRET: randomUUID() };
  const token = { open_id: 'brand', access_token: 'private-test', refresh_token: 'private-refresh',
    expires_in: 60, refresh_token_expires_in: 31536000 };
  const ok = (data: object) => Response.json({ code: 0, data });
  let checking: Post | null = null;
  let submits = 0, polls = 0, refreshes = 0, key = '';
  global.fetch = async (target, options) => {
    const path = new URL(String(target)).pathname;
    if (path.endsWith('/oauth2/token/')) return ok(token);
    if (path.endsWith('/oauth2/refresh_token/')) {
      refreshes++;
      return ok({ ...token, access_token: 'fresh', expires_in: 86400 });
    }
    if (path.endsWith('/business/get/')) return ok({ username: 'operator' });
    if (path.endsWith('/business/video/publish/')) {
      submits++;
      key = new URL(JSON.parse(String(options?.body)).video_url).pathname.split('/').pop()!;
      return ok({ share_id: 'receipt' });
    }
    if (path.endsWith('/business/publish/status/')) {
      if (++polls === 1) {
        checking = await jobs.findOne({ _id: id });
        throw new Error('dropped status response');
      }
      if (polls <= 12) return ok({ status: 'PUBLISH_COMPLETE' });
      return ok({ status: 'PUBLISH_COMPLETE', post_ids: ['7530880807844220000'] });
    }
    throw new Error('unexpected provider call');
  };

  // A non-fast-start file with the moov header split over two upload parts.
  const bytes = Buffer.concat([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(videoPartBytes - 24, 7)),
    box('moov', Buffer.from('videavc1avcC')), box('free', Buffer.from('tail'))]);
  const part = (at: number) => {
    const data = form('upload', video, 0, { offset: String(at), total: String(bytes.length) });
    data.set('part', new Blob([new Uint8Array(bytes.subarray(at, at + videoPartBytes))]));
    return act(db, data);
  };
  const read = (key: string, range = 'bytes=0-9', admin = false) => readVideo(db, key, admin,
    new Request('https://example.org/', { headers: { range } }));
  const dispatch = async () => {
    await jobs.updateOne({ _id: id }, { $set: { due: 0 } });
    await Promise.all([deliver(db), deliver(db)]);
  };
  try {
    await connect(db, 'tiktok', 'https://example.org/callback', 'code');
    const grants = await Promise.all([access(db, 'tiktok', 'brand'), access(db, 'tiktok', 'brand')]);
    expect(grants.map(grant => grant.token)).toEqual(['fresh', 'fresh']);
    expect(refreshes).toBe(1);
    expect(JSON.stringify(await db.collection('social_accounts').findOne())).not.toContain('private-refresh');

    const save = form('save', id, 0, { channel: 'tiktok', video, text: 'Wien' });
    await expect(part(videoPartBytes)).rejects.toThrow(/MP4/);
    await part(0);
    await expect(act(db, save)).rejects.toThrow(/MP4/);
    await part(videoPartBytes);
    downloaded = 0;
    await act(db, save);
    await expect(part(videoPartBytes)).rejects.toThrow(/MP4/);
    await act(db, form('save', reel, 0, { channel: 'instagram', video, text: 'Reel' }));
    expect(await db.collection('social_videos').countDocuments()).toBe(1);
    expect.soft(downloaded).toBeLessThan(500_000);
    downloaded = 0;
    expect((await read(id + '.wrong')).status).toBe(404);
    expect((await read(reel, 'bytes=9000000-', true)).status).toBe(416);
    const suffix = await read(reel, 'bytes=-4', true);
    expect(await suffix.text()).toBe('tail');

    await act(db, form('schedule', id, 1, { account: 'brand', due: String(Date.now() + 60000) }));
    expect(await deliver(db)).toBe(false);
    await dispatch();
    expect(key).toMatch(/^[a-f\d-]{36}\.[\w-]{43}$/);
    const stream = await read(key, 'bytes=3999995-4000005');
    expect(stream.status).toBe(206);
    expect(stream.headers.get('content-range')).toBe('bytes 3999995-4000005/' + bytes.length);
    expect(Buffer.from(await stream.arrayBuffer())).toEqual(bytes.subarray(3999995, 4000006));
    expect.soft(downloaded).toBeLessThan(500_000);
    const post = await jobs.findOne({ _id: id });
    await expect(act(db, form('cancel', id, post!.version))).rejects.toThrow(/Already submitted/);
    for (let i = 0; i < 12; i++) await dispatch();
    const waiting = await jobs.findOne({ _id: id });
    expect(checking).toMatchObject({ status: 'processing', due: expect.any(Number) });
    expect(waiting?.status).toBe('processing');
    expect(waiting!.due! - Date.now()).toBeGreaterThan(60_000);
    expect((await read(key)).status).toBe(206);
    await jobs.updateOne({ _id: id }, { $set: { keyUntil: Date.now() - 1 } });
    expect((await read(key)).status).toBe(404);
    await dispatch();
    expect(await jobs.findOne({ _id: id })).toMatchObject({ status: 'published', remoteId: '7530880807844220000' });
    expect((await read(key)).status).toBe(404);
    expect([submits, polls]).toEqual([1, 13]);
    expect((await jobs.findOne({ _id: reel }))?.status).toBe('draft');
  } finally {
    global.fetch = fetch;
    process.env = original;
    await db.dropDatabase();
    await client.close();
  }
});
