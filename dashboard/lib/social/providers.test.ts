import { publish, metrics, SocialError } from './providers';

const instagram = { channel: 'instagram' as const, user: '12345', token: 'private-test' };
const reddit = { channel: 'reddit' as const, user: 'abc', token: 'private-test' };
const photo = { text: 'Wien & Wohnung', alt: 'Vergleich', url: 'https://immo-wien.xyz/sample.jpg' };
const reply = (data: unknown, status = 200) => Response.json(data, { status });
afterEach(() => jest.restoreAllMocks());

test('an unfinished Instagram container is reused, and published only after FINISHED', async () => {
  const request = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply({ id: '601' }))
    .mockResolvedValueOnce(reply({ status_code: 'IN_PROGRESS' }))
    .mockResolvedValueOnce(reply({ status_code: 'FINISHED' }))
    .mockResolvedValueOnce(reply({ id: '901' }));
  await expect(publish(instagram, photo)).resolves.toEqual({ container: '601' });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe('https://graph.instagram.com/v27.0/12345/media');
  expect(String(request.mock.calls[0][1]?.body)).toContain('alt_text=Vergleich');
  await expect(publish(instagram, { ...photo, container: '601' })).resolves.toEqual({ remoteId: '901' });
  expect(request.mock.calls[3][0]).toMatch(/12345\/media_publish$/);
  expect(String(request.mock.calls[3][1]?.body)).toBe('creation_id=601');
  for (const [url, init] of request.mock.calls) {
    expect(String(url)).not.toContain('private-test');
    expect(init).toMatchObject({ redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer private-test' } });
  }
});

test('Reddit sends a single self post to ImmoWien and catches errors inside HTTP 200', async () => {
  const request = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply({ json: { errors: [['RATELIMIT', 'secret message']] } }))
    .mockResolvedValueOnce(reply({ json: { data: { id: 'a1b' }, errors: [] } }));
  const copy = { title: 'Title', text: 'Text & 5 €' };
  await expect(publish(reddit, copy)).rejects.toMatchObject({ uncertain: false });
  await expect(publish(reddit, copy)).resolves.toEqual({ remoteId: 'a1b' });
  expect(request.mock.calls[0][0]).toBe('https://oauth.reddit.com/api/submit');
  expect(Object.fromEntries(new URLSearchParams(String(request.mock.calls[0][1]?.body)))).toMatchObject({
    ...copy, sr: 'ImmoWien', kind: 'self', api_type: 'json',
  });
});

test('a lost response after submitting is never a safe retry', async () => {
  jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('private-test')).mockResolvedValueOnce(reply({}, 503));
  for (const reason of ['timeout', 'gateway']) {
    await expect(publish(reddit, { title: reason, text: 'Text' })).rejects.toMatchObject({ uncertain: true });
  }
  expect(new SocialError('Safe message').uncertain).toBe(false);
});

test('reads only the returned post and separates a missing count from zero', async () => {
  jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply({ permalink: 'https://www.instagram.com/p/ABC/', comments_count: 0 }))
    .mockResolvedValueOnce(reply({ data: { children: [{ data: { id: 'a1b', score: -1, num_comments: 8 } }] } }));
  await expect(metrics(instagram, '901')).resolves.toMatchObject({ url: 'https://www.instagram.com/p/ABC/', comments: 0, likes: null });
  await expect(metrics(reddit, 'a1b')).resolves.toMatchObject({ score: -1, comments: 8 });
});

test('a provider rejection before submission can be corrected without risking a duplicate', async () => {
  const request = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply({ id: '601' }))
    .mockResolvedValueOnce(reply({ status_code: 'ERROR' }));
  await expect(publish(instagram, photo)).rejects.toMatchObject({ uncertain: false });
  expect(request).toHaveBeenCalledTimes(2);
});
