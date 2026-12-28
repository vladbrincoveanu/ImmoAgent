import type { Channel } from './types';

export type Access = { channel: Channel; user: string; token: string };
export const graph = 'https://graph.instagram.com/v27.0';
export const reddit = 'https://oauth.reddit.com';
export const userAgent = () => 'web:xyz.immo-wien.publisher:v1.0 (by /u/' + process.env.REDDIT_USERNAME + ')';

export class SocialError extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

const unknown = () => new SocialError('Check the channel before posting again. Delivery could not be confirmed.', true);

// Only the two public write requests can have an ambiguous outcome. Never include a
// provider's response body, request URL or headers in a log or an operator message.
export async function request(url: string, headers: Record<string, string>, body?: BodyInit, final = false) {
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', body, headers, cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(final ? 20_000 : 8_000),
    });
    if (response.status === 401 || response.status === 403) throw new SocialError('Check permissions and reconnect the account.');
    if (response.status === 429) throw new SocialError('Rate limit reached. Try later.');
    if (final && (response.status >= 500 || response.status === 408)) throw unknown();
    if (!response.ok) throw new SocialError('The provider rejected the request. Check the post and account.');
    return await response.json();
  } catch (e) {
    if (e instanceof SocialError) throw e;
    if (final) throw unknown();
    throw new SocialError('Could not reach the provider. Try later.');
  }
}

function call(access: Access, path: string, data?: Record<string, string>, final = false) {
  const headers: Record<string, string> = { Authorization: 'Bearer ' + access.token };
  if (access.channel === 'reddit') headers['User-Agent'] = userAgent();
  return request((access.channel === 'reddit' ? reddit : graph) + path, headers,
    data && new URLSearchParams(data), final);
}

type Content = { title?: string; text: string; url?: string; alt?: string; container?: string };
type Delivery = { remoteId: string } | { container: string };

export async function publish(access: Access, post: Content): Promise<Delivery> {
  if (access.channel === 'reddit') {
    const result = await call(access, '/api/submit', {
      sr: 'ImmoWien', kind: 'self', api_type: 'json', title: post.title!, text: post.text,
    }, true);
    if (result?.json?.errors?.length) throw new SocialError('Reddit declined the post. Check the rules or try later.');
    const id = result?.json?.data?.id;
    if (typeof id !== 'string' || !/^[a-z0-9]+$/i.test(id)) throw unknown();
    return { remoteId: id };
  }

  const container = post.container || (await call(access, '/' + access.user + '/media', {
    image_url: post.url!, caption: post.text, alt_text: post.alt!,
  }))?.id;
  if (typeof container !== 'string' || !/^\d+$/.test(container)) throw new SocialError('Instagram could not load this image.');
  const result = await call(access, '/' + container + '?fields=status_code');
  if (result?.status_code === 'IN_PROGRESS') return { container };
  if (result?.status_code === 'PUBLISHED') throw unknown();
  if (result?.status_code !== 'FINISHED') throw new SocialError('Instagram could not prepare the image. Check the JPEG and try again.');
  const media = await call(access, '/' + access.user + '/media_publish', { creation_id: container }, true);
  if (typeof media?.id !== 'string' || !/^\d+$/.test(media.id)) throw unknown();
  return { remoteId: media.id };
}

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

export async function metrics(access: Access, id: string) {
  if (access.channel === 'reddit') {
    const result = await call(access, '/api/info?id=t3_' + id);
    const post = result?.data?.children?.[0]?.data;
    if (post?.id !== id) throw new SocialError('Reddit could not find this post.');
    return { score: count(post.score), comments: count(post.num_comments), url: 'https://www.reddit.com/r/ImmoWien/comments/' + id + '/' };
  }
  const post = await call(access, '/' + id + '?fields=permalink,like_count,comments_count');
  const url = typeof post?.permalink === 'string' && /^https:\/\/(www\.)?instagram\.com\//.test(post.permalink)
    ? post.permalink : null;
  return { likes: count(post?.like_count), comments: count(post?.comments_count), url };
}
