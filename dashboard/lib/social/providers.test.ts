import { publish, metrics } from './providers';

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

const video = { text: 'Wien & Wohnung', video: 'clip', url: 'https://immo-wien.xyz/social-video/temporary' };
const tiktok = { channel: 'tiktok' as const, user: 'owner', token: 'private-test' };

test('a Reel uses the video URL and waits for Instagram to finish transcoding', async () => {
  const request = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply({ id: '601' }))
    .mockResolvedValueOnce(reply({ status_code: 'IN_PROGRESS' }))
    .mockResolvedValueOnce(reply({ status_code: 'FINISHED' }))
    .mockResolvedValueOnce(reply({ id: '901' }));
  await expect(publish(instagram, video)).resolves.toEqual({ container: '601' });
  expect(Object.fromEntries(new URLSearchParams(String(request.mock.calls[0][1]?.body)))).toEqual({
    media_type: 'REELS', video_url: video.url, caption: video.text, share_to_feed: 'true',
  });
  await expect(publish(instagram, { ...video, container: '601' })).resolves.toEqual({ remoteId: '901' });
  expect(request.mock.calls[3][0]).toMatch(/12345\/media_publish$/);
});

test('TikTok uses the Accounts API and distinguishes a receipt from a public post ID', async () => {
  const request = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply({ code: 0, data: { share_id: 'accepted/1' } }))
    .mockResolvedValueOnce(reply({ code: 0, data: { status: 'PUBLISH_COMPLETE' } }))
    .mockResolvedValueOnce(reply({ code: 0, data: { status: 'PUBLISH_COMPLETE', post_ids: ['7530880807844220000'] } }))
    .mockResolvedValueOnce(reply({ code: 0, data: { status: 'FAILED' } }));
  const receipt = { container: 'accepted/1' };
  await expect(publish(tiktok, video)).resolves.toEqual(receipt);
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('https://business-api.tiktok.com/open_api/v1.3/business/video/publish/');
  expect(options?.headers).toMatchObject({ 'Access-Token': tiktok.token });
  expect(JSON.parse(String(options?.body))).toEqual({
    business_id: tiktok.user, video_url: video.url, post_info: { caption: video.text,
      disable_comment: false, disable_duet: true, disable_stitch: true, is_brand_organic: true, is_branded_content: false },
  });
  const pending = { ...receipt, text: video.text };
  await expect(publish(tiktok, pending)).resolves.toEqual(receipt);
  await expect(publish(tiktok, pending)).resolves.toEqual({ remoteId: '7530880807844220000' });
  await expect(publish(tiktok, pending)).resolves.toEqual({ rejected: true });
  for (const [url, init] of request.mock.calls.slice(1)) {
    expect(String(url)).toMatch(/\/business\/publish\/status\/\?business_id=owner&publish_id=accepted%2F1$/);
    expect(init?.method).toBe('GET');
  }
});

test('a missing TikTok receipt does not invite a second submission', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValueOnce(reply({ code: 0, data: {} }));
  await expect(publish(tiktok, video)).rejects.toMatchObject({ uncertain: true });
});
