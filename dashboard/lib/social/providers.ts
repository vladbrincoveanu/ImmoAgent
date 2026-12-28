import type { Channel } from './types';

export type Access = { channel: Channel; user: string; token: string };
export const graph = 'https://graph.instagram.com/v27.0';
export const tikTok = 'https://business-api.tiktok.com/open_api/v1.3';
export const reddit = 'https://oauth.reddit.com';
export const userAgent = () => 'web:xyz.immo-wien.publisher:v1.0 (by /u/' + process.env.REDDIT_USERNAME + ')';

export class SocialError extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

const unknown = () => new SocialError('Check the channel before posting again. Delivery could not be confirmed.', true);

// Public write requests can have an ambiguous outcome. Never include a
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

type Content = { video?: string; title?: string; text: string; url?: string; alt?: string; container?: string };
type Delivery = { remoteId: string } | { container: string } | { rejected: true };

// The Accounts API publishes an owned brand's post asynchronously. A share ID
// is a receipt, not a draft container. Never submit the video a second time.
async function tikTokVideo(access: Access, post: Content): Promise<Delivery> {
  const headers = { 'Access-Token': access.token };
  if (post.container) {
    const query = new URLSearchParams({ business_id: access.user, publish_id: post.container });
    const result = await request(tikTok + '/business/publish/status/?' + query, headers);
    if (result?.code !== 0) throw unknown();
    const { status, post_ids } = result.data ?? {};
    if (status === 'FAILED') return { rejected: true };
    const id = Array.isArray(post_ids) && post_ids[0];
    if (status === 'PUBLISH_COMPLETE' && typeof id === 'string' && /^\d+$/.test(id)) return { remoteId: id };
    return { container: post.container };
  }
  if (!post.video || !post.url) throw new SocialError('Choose an MP4 for TikTok.');
  const result = await request(tikTok + '/business/video/publish/', { ...headers, 'Content-Type': 'application/json' },
    JSON.stringify({ business_id: access.user, video_url: post.url, post_info: {
      caption: post.text, is_brand_organic: true, is_branded_content: false,
      disable_comment: false, disable_duet: true, disable_stitch: true,
    } }), true);
  if ([40001, 40002, 40105, 40908].includes(result?.code) && !result?.data?.share_id) {
    throw new SocialError('TikTok declined the request. Check publishing permissions, the verified media URL and the MP4.');
  }
  const receipt = result?.data?.share_id;
  if (result?.code !== 0 || typeof receipt !== 'string' || !receipt) throw unknown();
  return { container: receipt };
}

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

  if (access.channel === 'tiktok') return tikTokVideo(access, post);

  const container = post.container || (await call(access, '/' + access.user + '/media', post.video ? {
    media_type: 'REELS', video_url: post.url!, caption: post.text, share_to_feed: 'true',
  } : {
    image_url: post.url!, caption: post.text, alt_text: post.alt!,
  }))?.id;
  if (typeof container !== 'string' || !/^\d+$/.test(container)) throw new SocialError('Instagram could not load the media.');
  const result = await call(access, '/' + container + '?fields=status_code');
  if (result?.status_code === 'IN_PROGRESS') return { container };
  if (result?.status_code === 'PUBLISHED') throw unknown();
  if (result?.status_code !== 'FINISHED') throw new SocialError('Instagram could not prepare this file. Check its format and try again.');
  const media = await call(access, '/' + access.user + '/media_publish', { creation_id: container }, true);
  if (typeof media?.id !== 'string' || !/^\d+$/.test(media.id)) throw unknown();
  return { remoteId: media.id };
}

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

export async function metrics(access: Access, id: string) {
  if (access.channel === 'tiktok') throw new SocialError('Check engagement in TikTok.');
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
