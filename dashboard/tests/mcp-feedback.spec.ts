import { expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { test } from './mcp-fixture';

const endpoint = '/api/mcp/feedback';

test('feedback validates access, size, format and private credentials before saving', async ({ request, mcp }) => {
  const { db, key, run, invoke } = mcp;
  const seats = db.collection('mcp_seats');
  const inbox = db.collection('mcp_feedback');
  const headers = { Authorization: 'Bearer ' + key };
  const marketKey = 'immo_market_' + randomBytes(32).toString('base64url');
  const note = { message: 'Test ' + run, email: run + '@example.org' };
  const send = (data: object | string, extra = {}) => request.post(endpoint, { headers: { ...headers, ...extra }, data });
  const fixtures = { $or: [{ email: note.email }, { message: note.message }] };
  try {
    expect((await request.post(endpoint, { data: note })).status()).toBe(401);
    expect((await send(note, { Origin: 'https://example.net' })).status()).toBe(403);
    expect((await request.get(endpoint, { headers })).status()).toBe(405);
    expect((await send('bad JSON', { 'Content-Type': 'application/json' })).status()).toBe(400);
    expect((await send(note, { 'Content-Type': 'text/plain' })).status()).toBe(415);
    expect((await send({ message: 'ü'.repeat(9000), email: note.email })).status()).toBe(413);
    for (const data of [{ message: ' ' }, { message: 'a'.repeat(1501) }, { message: key },
      { category: 'private' }, { email: 'invalid' }, { extra: 'unexpected' }]) {
      const response = await send({ ...note, ...data });
      expect(response.status()).toBe(400);
      expect(await response.text()).not.toContain(key);
    }
    expect((await seats.findOne({ reservation: run }))?.calls).toBeUndefined();
    for (const input of [{ ...note, message: marketKey }, { ...note, email: marketKey + '@example.org' }]) {
      expect((await send(input)).status()).toBe(400);
      expect((await invoke('send_feedback', input)).isError).toBe(true);
    }
    const ahead = { window: Math.floor(Date.now() / 60000) + 2, requests: 60 };
    await seats.updateOne({ reservation: run }, { $set: ahead });
    expect((await send(note)).status()).toBe(429);
    expect(await seats.findOne({ reservation: run })).toMatchObject(ahead);
    await seats.updateOne({ reservation: run }, { $set: { state: 'suspended' } });
    expect((await send(note)).status()).toBe(401);
    expect(await inbox.countDocuments(fixtures)).toBe(0);
  } finally {
    await inbox.deleteMany(fixtures);
  }
});

test('HTTP and MCP share one retry-safe allowance, including interrupted writes', async ({ request, mcp }) => {
  const { db, key, run, invoke } = mcp;
  const inbox = db.collection('mcp_feedback');
  const email = run + '@example.org';
  const note = { message: '  Wrong rent in 1020  ', email };
  const send = (data: object) => request.post(endpoint, { headers: { Authorization: 'Bearer ' + key }, data });
  const rpc = () => invoke('send_feedback', { email, category: 'other', message: note.message.trim() });
  // Keep the burst and its retries within a single UTC hour.
  await expect.poll(() => Date.now() % 3600000, { timeout: 10000 }).toBeLessThan(3595000);
  try {
    const [tools, direct] = await Promise.all([
      Promise.all(Array.from({ length: 6 }, rpc)),
      Promise.all(Array.from({ length: 6 }, () => send(note))),
    ]);
    for (const result of tools) expect(result.structuredContent).toEqual({ received: true });
    expect(tools[0].content[0].text).toBe('Immo-Wien received your feedback.');
    for (const response of direct) {
      expect(response.status()).toBe(200);
      expect(response.headers()['cache-control']).toContain('no-store');
      expect(await response.json()).toEqual({ received: true });
    }
    const saved = await inbox.find({ email }, { projection: { _id: 0 } }).toArray();
    expect(saved).toEqual([{ category: 'other', message: note.message.trim(), email, created_at: expect.any(Date) }]);

    const more = await Promise.all(Array.from({ length: 8 }, (_, i) => send({ email, message: 'Note ' + i })));
    expect(more.filter(r => r.status() === 200)).toHaveLength(4);
    for (const r of more.filter(r => r.status() !== 200)) {
      expect(r.status()).toBe(429);
      expect(Number(r.headers()['retry-after'])).toBeGreaterThan(0);
    }
    expect((await send(note)).status()).toBe(200);
    expect(await inbox.countDocuments({ email })).toBe(5);

    // Reproduce a reserved slot with no inbox write. Retrying completes that
    // slot even at the limit, without admitting a sixth distinct message.
    await inbox.deleteOne({ email, message: note.message.trim() });
    expect((await rpc()).structuredContent).toEqual({ received: true });
    expect((await send({ email, message: 'Excess' })).status()).toBe(429);
    expect(await inbox.countDocuments({ email })).toBe(5);
  } finally {
    await inbox.deleteMany({ email });
  }
});
