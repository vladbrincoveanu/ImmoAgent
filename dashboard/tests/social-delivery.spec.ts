import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { test, expect } from '@playwright/test';
import robots from '../app/robots';
import { connect, disconnect, maintainInstagram } from '../lib/social/accounts';
import { act, deliver, listPosts, readImage } from '../lib/social/queue';
import type { Post } from '../lib/social/types';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';

test('a due post is claimed once and the private JPEG is available only while Instagram prepares it', async () => {
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('social_test_' + randomBytes(8).toString('hex'));
  const jobs = db.collection<Post>('social_posts');
  const id = randomUUID();
  const original = process.env, fetch = global.fetch;
  process.env = { ...original, SOCIAL_TOKEN_KEY: randomBytes(32).toString('hex'), INSTAGRAM_APP_ID: 'fixture',
    INSTAGRAM_APP_SECRET: 'private-test', SOCIAL_CRON_SECRET: randomUUID(), REDDIT_CLIENT_ID: 'app',
    REDDIT_CLIENT_SECRET: 'test-secret', REDDIT_USERNAME: 'example' };
  const form = (action: string, version: number, extra: Record<string, string> = {}) => {
    const data = new FormData();
    for (const [k,v] of Object.entries({ action, id, version: String(version), account: '123', ...extra })) data.set(k, v);
    return data;
  };
  const reply = (data: unknown) => Response.json(data);
  let mediaPath = '', creations = 0, checks = 0, published = 0, submissions = 0;
  global.fetch = async (target, options) => {
    const url = new URL(String(target));
    if (url.pathname === '/oauth/access_token') return reply({ data: [{ access_token: 'short' }] });
    if (url.pathname === '/access_token') return reply({ access_token: 'private-token', expires_in: 86400 });
    if (url.pathname === '/refresh_access_token') return Response.json({}, { status: 503 });
    if (url.pathname === '/v27.0/me') return reply({ user_id: '123', username: 'operator' });
    if (url.pathname === '/v27.0/123/media') {
      creations++;
      const link = new URL((options?.body as URLSearchParams).get('image_url')!);
      mediaPath = link.pathname;
      expect(link.origin).toBe('https://immo-wien.xyz');
      expect((await readImage(db, mediaPath.split('/').pop()!, false)).status).toBe(200);
      return reply({ id: '601' });
    }
    if (url.pathname === '/v27.0/601') return reply({ status_code: ++checks === 1 ? 'IN_PROGRESS' : 'FINISHED' });
    if (url.pathname === '/v27.0/123/media_publish') return reply({ id: String(++published) });
    if (url.pathname === '/api/v1/access_token') return reply({ scope: 'identity submit read', access_token: 'access', refresh_token: 'refresh' });
    if (url.pathname === '/api/v1/me') return reply({ id: 'abc', name: 'example' });
    if (url.pathname === '/api/submit') {
      submissions++;
      throw new Error('dropped response with private-token');
    }
    throw new Error('unexpected provider call');
  };
  try {
    await connect(db, 'instagram', 'https://example.org/callback', 'code');
    const stored = await db.collection('social_accounts').findOne();
    expect(stored?.credential).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain('private-token');
    const create = form('save', 0, { channel: 'instagram', text: 'Wien\r\n' + 'a'.repeat(2195), alt: 'Two homes' });
    await expect(act(db, create)).rejects.toThrow(/image/);
    create.set('image', new Blob([new Uint8Array(await readFile('public/social/vienna-de-2026-12-13.jpg'))]), 'photo.jpg');
    await act(db, create);
    await expect(act(db, create)).rejects.toThrow(/changed/);
    await expect(act(db, form('publish', 1, { account: 'different' }))).rejects.toThrow(/account/);
    const future = { due: String(Date.now() + 100000) };
    await act(db, form('schedule', 1, future));
    expect(await deliver(db)).toBe(false);
    await act(db, form('cancel', 2));
    expect((await jobs.findOne({ _id: id }))?.status).toBe('draft');
    await act(db, form('schedule', 3, future));
    await disconnect(db, 'instagram', '123');
    await jobs.updateOne({ _id: id }, { $set: { due: 0 } });
    await deliver(db);
    expect((await jobs.findOne({ _id: id }))?.status).toBe('failed');
    expect(creations).toBe(0);
    await connect(db, 'instagram', 'https://example.org/callback', 'again');
    // Renewal failures should reach the scheduler without blocking a still-valid grant.
    await expect(maintainInstagram(db)).rejects.toThrow();
    await act(db, form('cancel', 6));
    await act(db, form('publish', 7));
    const disallowed = [robots().rules].flat().flatMap(rule => rule.disallow ?? []);
    expect(disallowed.filter(prefix => mediaPath.startsWith(prefix))).toEqual([]);
    const [post] = await listPosts(db);
    expect(post.status).toBe('processing');
    expect(post).not.toHaveProperty('key');
    expect(post).not.toHaveProperty('image');
    expect(await deliver(db)).toBe(false);
    await jobs.updateOne({ _id: id }, { $set: { due: 0 } });
    await Promise.all([deliver(db), deliver(db), deliver(db)]);
    expect([creations, checks, published]).toEqual([1, 2, 1]);
    expect((await jobs.findOne({ _id: id }))?.status).toBe('published');
    expect((await readImage(db, mediaPath.split('/').pop()!, false)).status).toBe(404);

    await connect(db, 'reddit', 'https://example.org/callback', 'reddit');
    const other = { id: randomUUID(), account: 'abc' };
    await act(db, form('save', 0, { ...other, channel: 'reddit', text: 'Body', title: 'Title' }));
    await act(db, form('publish', 1, other));
    expect(await deliver(db)).toBe(false);
    const uncertain = await jobs.findOne({ _id: other.id });
    expect(uncertain?.status).toBe('uncertain');
    expect(uncertain?.message).not.toContain('private-token');
    await expect(act(db, form('cancel', uncertain!.version, other))).rejects.toThrow(/changed/);
    expect(submissions).toBe(1);
  } finally {
    global.fetch = fetch;
    process.env = original;
    await db.dropDatabase();
    await client.close();
  }
});
