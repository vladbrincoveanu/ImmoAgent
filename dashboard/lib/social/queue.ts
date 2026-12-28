import { Binary, type Db, MongoServerError } from 'mongodb';
import sharp from 'sharp';
import { z } from 'zod';
import { nonce } from '../mcp/access';
import { site } from '../site';
import { access, connection } from './accounts';
import { metrics, publish, SocialError } from './providers';
import { sealClip, streamClip, uploadPart } from './video';
import { maxImageBytes, type Post } from './types';

type Stored = Post & { image?: Binary; key?: string; keyUntil?: number; container?: string; polls?: number };
const posts = (db: Db) => db.collection<Stored>('social_posts');
const publicFields = { projection: { image: 0, key: 0, keyUntil: 0, container: 0, polls: 0 } };
export const scheduler = () => (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production') &&
  (process.env.SOCIAL_CRON_SECRET?.length ?? 0) >= 32;

export async function listPosts(db: Db): Promise<Post[]> {
  const active = await posts(db).find({ status: { $ne: 'published' } }, publicFields).sort({ updated: -1 }).toArray();
  const recent = await posts(db).find({ status: 'published' }, publicFields).sort({ updated: -1 }).limit(25).toArray();
  return [...active, ...recent].map(post =>
    post.status === 'sending' && Date.now() - post.updated > 120_000
      ? { ...post, status: 'uncertain', message: 'Delivery interrupted. Check the channel before posting again.' }
      : post);
}

const identity = { id: z.uuid(), version: z.coerce.number().int().min(0) };
// Multipart forms expand each textarea newline to CRLF. Count it once, as the browser does.
const field = (max: number) => z.string().trim().overwrite(s => s.replace(/\r\n/g, '\n')).min(1).max(max);
const draft = z.union([
  z.object({ ...identity, channel: z.enum(['instagram', 'tiktok']), text: field(2200), video: z.uuid() }),
  z.object({ ...identity, channel: z.literal('instagram'), text: field(2200), alt: field(1000), video: z.never().optional() }),
  z.object({ ...identity, channel: z.literal('reddit'), text: field(40000), video: z.never().optional(), title: field(300).regex(/^[^\n\r]+$/) }),
]);

async function photo(raw: FormDataEntryValue | null) {
  if (!raw || typeof raw === 'string' || raw.size > maxImageBytes) throw new SocialError('Choose an image up to 4 MB.');
  try {
    const input = sharp(Buffer.from(await raw.arrayBuffer()), { limitInputPixels: 25_000_000 });
    const data = await input.metadata();
    if (!['jpeg', 'png', 'webp'].includes(data.format)) throw new Error();
    const { width, height } = data.autoOrient;
    if (width < 320 || width / height < 0.8 || width / height > 1.91) {
      throw new SocialError('Use an image at least 320 pixels wide, between 4∶5 and 1.91∶1.');
    }
    const jpeg = await input.rotate().resize({ width: 1080, withoutEnlargement: true })
      .flatten({ background: 'white' }).jpeg({ quality: 92 }).toBuffer();
    return new Binary(jpeg);
  } catch (e) {
    if (e instanceof SocialError) throw e;
    throw new SocialError('Choose a readable JPEG, PNG or WebP under 25 megapixels.');
  }
}

// A stable draft ID makes a repeat click or a lost save response harmless.
export async function save(db: Db, form: FormData) {
  const parsed = draft.safeParse(Object.fromEntries(form));
  if (!parsed.success) throw new SocialError('Check the text and character limits.');
  const { id, version, ...copy } = parsed.data;
  if (copy.video && !version) await sealClip(db, copy.video);
  const image = copy.channel === 'instagram' && !copy.video && (!version || form.has('image')) ? await photo(form.get('image')) : undefined;
  const row = { ...copy, ...(image && { image }), status: 'draft' as const, updated: Date.now(), version: version + 1 };
  if (!version) {
    try {
      await posts(db).insertOne({ _id: id, ...row });
      return;
    } catch (e) {
      if (!(e instanceof MongoServerError && e.code === 11000)) throw e;
    }
  } else {
    const result = await posts(db).updateOne({ _id: id, channel: copy.channel, video: copy.video ?? { $exists: false }, version, status: 'draft' }, { $set: row });
    if (result.matchedCount) return;
  }
  throw changed();
}

const changed = () => new SocialError('This post changed. Refresh and review it again.');
const match = z.object({ ...identity, action: z.enum(['publish', 'schedule', 'cancel', 'finish', 'metrics']) });

export async function act(db: Db, form: FormData) {
  if (form.get('action') === 'upload') return uploadPart(db, form);
  if (form.get('action') === 'save') return save(db, form);
  const input = match.safeParse(Object.fromEntries(form));
  if (!input.success) throw new SocialError('Invalid action.');
  const { action, id, version } = input.data;
  const filter = { _id: id, version };
  const doc = await posts(db).findOne(filter, publicFields);
  if (!doc) throw changed();
  const now = Date.now();
  if (action === 'cancel') {
    if (doc.channel === 'tiktok' && doc.status === 'processing') throw new SocialError('Already submitted to TikTok. Check its status.');
    const result = await posts(db).updateOne({ ...filter, status: { $in: ['scheduled', 'processing', 'failed'] } }, {
      $set: { status: 'draft', updated: now }, $inc: { version: 1 },
      $unset: { due: 1, account: 1, name: 1, key: 1, keyUntil: 1, container: 1, polls: 1, message: 1 },
    });
    if (!result.matchedCount) throw changed();
    return;
  }
  if (action === 'metrics') {
    if (doc.status !== 'published' || !doc.remoteId || !doc.account) throw changed();
    const stats = await metrics(await access(db, doc.channel, doc.account), doc.remoteId);
    await posts(db).updateOne(filter, { $set: { stats } });
    return;
  }
  if (action === 'finish') {
    if (doc.status !== 'processing' || !doc.due || doc.due > now) throw new SocialError('Wait until the next status check.');
    return deliver(db, id);
  }
  if (doc.status !== 'draft') throw changed();
  const account = await connection(db, doc.channel);
  if (!account.user || form.get('account') !== account.user) throw new SocialError('Check the connected account and review this post again.');
  const due = action === 'schedule' ? Number(form.get('due')) : now;
  if (action === 'schedule' && (!scheduler() || !Number.isSafeInteger(due) || due <= now || due > 8.64e15)) {
    throw new SocialError('Enable the scheduler and choose a future date.');
  }
  const queued = await posts(db).updateOne({ ...filter, status: 'draft' }, {
    $set: { status: 'scheduled', updated: now, due, account: account.user, name: account.name },
    $inc: { version: 1 },
  });
  if (!queued.matchedCount) throw changed();
  if (action === 'publish') return deliver(db, id);
}

// Never reclaim a sending row. The remote platform may have accepted the post
// even if this process died before recording the receipt.
export async function deliver(db: Db, id?: string) {
  const now = Date.now();
  // A TikTok receipt check is read-only. Lease it for two minutes so a
  // stopped worker cannot strand it. All write attempts stay exclusive.
  const checking = { $and: [{ $eq: ['$channel', 'tiktok'] }, { $eq: ['$status', 'processing'] }, '$container'] };
  const doc = await posts(db).findOneAndUpdate({
    ...(id && { _id: id }), status: { $in: ['scheduled', 'processing'] }, due: { $lte: now },
  }, [{ $set: {
    status: { $cond: [checking, 'processing', 'sending'] }, due: { $cond: [checking, now + 120_000, '$due'] },
    updated: now, version: { $add: ['$version', 1] },
  } }], { sort: { due: 1 }, returnDocument: 'after', projection: { image: 0, key: 0 } });
  if (!doc) return false;
  const filter = { _id: doc._id, version: doc.version };
  let update: Partial<Stored>;
  try {
    const auth = await access(db, doc.channel, doc.account!);
    let url: string | undefined;
    if (doc.channel !== 'reddit' && !doc.container) {
      const key = nonce();
      await posts(db).updateOne(filter, { $set: { key, ...(doc.video && { keyUntil: Date.now() + 3_600_000 }) } });
      url = site + (doc.video ? '/social-video/' : '/social-image/') + doc._id + '.' + key;
    }
    const result = await publish(auth, { ...doc, url });
    if ('rejected' in result) {
      update = { status: 'failed', message: 'TikTok reported that publishing failed. Check the file and account.' };
    } else if ('remoteId' in result) {
      update = { status: 'published', remoteId: result.remoteId };
    } else {
      update = processing(doc, result.container);
    }
  } catch (e) {
    // TikTok may already be live. A failed status read (including an expired
    // grant) can only cause another status read, never another submission.
    const known = e instanceof SocialError;
    update = doc.channel === 'tiktok' && doc.container ? processing(doc, doc.container)
      : { status: known && !e.uncertain ? 'failed' : 'uncertain',
        message: known ? e.message : 'Delivery unconfirmed. Check the channel before posting again.' };
  }
  await posts(db).updateOne(filter, {
    $set: { ...update, updated: Date.now() }, $inc: { version: 1 },
    ...(update.status !== 'processing' && { $unset: { key: 1, keyUntil: 1, container: 1, polls: 1 } }),
  });
  return true;
}

function processing(doc: Stored, container: string): Partial<Stored> {
  const polls = (doc.polls ?? 0) + 1;
  if (doc.channel === 'instagram' && polls > (doc.video ? 10 : 4)) {
    return { status: 'failed', message: 'Instagram is still preparing the file. Try the draft again later.' };
  }
  // An accepted TikTok can spend hours in review before receiving a public ID.
  const minutes = doc.channel === 'tiktok' ? Math.min(polls, 30) : 1;
  return { status: 'processing', container, polls, due: Date.now() + minutes * 60_000 };
}

function mediaFilter(id: string, admin: boolean) {
  return admin ? { _id: id } : {
    _id: id.split('.')[0], key: id.split('.')[1], status: { $in: ['sending', 'processing'] as const }, updated: { $gt: Date.now() - 3_600_000 },
  };
}

export async function readVideo(db: Db, id: string, admin: boolean, request: Request) {
  // Long-running moderation must not renew the provider's download URL.
  const filter = { ...mediaFilter(id, admin), ...(!admin && { keyUntil: { $gt: Date.now() } }) };
  const post = await posts(db).findOne(filter, { projection: { video: 1 } });
  if (!post?.video) return new Response(null, { status: 404 });
  return streamClip(db, post.video, request);
}

export async function readImage(db: Db, id: string, admin: boolean) {
  const post = await posts(db).findOne(mediaFilter(id, admin), { projection: { image: 1 } });
  if (!post?.image) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(post.image.buffer), {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' },
  });
}
