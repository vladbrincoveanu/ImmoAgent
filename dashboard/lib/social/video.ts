import { Binary, type Db } from 'mongodb';
import { z } from 'zod';
import { SocialError } from './providers';
import { maxVideoBytes, videoPartBytes } from './types';

type Clip = { _id: string; total: number; size: number; parts: Binary[]; expires?: Date };
const clips = (db: Db) => db.collection<Clip>('social_videos');
// Subdivide each upload so a tiny range read needs at most one or two
// 62.5 KB blocks. A single document keeps sealing and expiration atomic.
const block = videoPartBytes / 64;
const incomplete = () => new SocialError('Upload a complete H.264 MP4 up to 16 MB.');
const upload = z.object({
  id: z.uuid(), offset: z.coerce.number().int().min(0), total: z.coerce.number().int().positive().max(maxVideoBytes),
});

// Each request fits below the hosting limit. A whole clip and BSON overhead
// fit in one MongoDB document. The next offset is a compare-and-swap guard.
export async function uploadPart(db: Db, form: FormData) {
  const input = upload.safeParse(Object.fromEntries(form));
  const file = form.get('part');
  if (!input.success || !file || typeof file === 'string') throw incomplete();
  const { id, offset, total } = input.data;
  if (offset >= total || file.size !== Math.min(total - offset, videoPartBytes)) throw incomplete();
  const data = Buffer.from(await file.arrayBuffer());
  const parts: Binary[] = [];
  for (let at = 0; at < data.length; at += block) parts.push(new Binary(data.subarray(at, at + block)));
  if (!offset) {
    if (data.length < 12 || data.toString('latin1', 4, 8) !== 'ftyp') throw incomplete();
    await clips(db).createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    await clips(db).insertOne({ _id: id, total, size: file.size, parts, expires: new Date(Date.now() + 86_400_000) });
  } else {
    const result = await clips(db).updateOne({ _id: id, total, size: offset, expires: { $gt: new Date() } },
      { $push: { parts: { $each: parts } }, $inc: { size: file.size } });
    if (!result.matchedCount) throw incomplete();
  }
}

// Mongo projects only the requested blocks onto the wire. Retain the last
// window so adjacent MP4 headers don't each make a database round trip.
function reader(db: Db, id: string) {
  let base = -1, data = Buffer.alloc(0);
  return async (start: number, end: number) => {
    if (base < 0 || start < base || end > base + data.length) {
      const first = Math.floor(start / block);
      const count = Math.ceil(end / block) - first;
      const clip = await clips(db).findOne({ _id: id }, { projection: { parts: { $slice: [first, count] } } });
      if (!clip) throw incomplete();
      base = first * block;
      data = Buffer.concat(clip.parts.map(p => p.buffer));
      if (end > base + data.length) throw incomplete();
    }
    return data.subarray(start - base, end - base);
  };
}

// Read the box headers and video metadata, skipping the media payload even
// when the movie index is at the end of the file.
async function checkMP4(read: ReturnType<typeof reader>, size: number) {
  let video = false, media = false;
  for (let at = 0; at < size;) {
    if (at + 8 > size) throw incomplete();
    const header = await read(at, Math.min(at + 16, size));
    const type = header.toString('latin1', 4, 8);
    let length = header.readUInt32BE(0) || size - at;
    if (length === 1) {
      if (header.length < 16) throw incomplete();
      length = Number(header.readBigUInt64BE(8));
      if (length < 16) throw incomplete();
    }
    if (length < 8 || at + length > size) throw incomplete();
    if (type === 'moov') {
      const moov = await read(at + 8, at + length);
      video = moov.includes('vide') && moov.includes('avc1') && moov.includes('avcC');
    }
    if (type === 'mdat' && length > 8) media = true;
    at += length;
  }
  if (!video || !media) throw incomplete();
}

// Sealed clips have no expiry and can be shared by multiple reviewed posts.
// No upload can replace the bytes of a scheduled post.
export async function sealClip(db: Db, id: string) {
  const clip = await clips(db).findOne({ _id: id }, { projection: { parts: 0 } });
  if (!clip || clip.total !== clip.size) throw incomplete();
  if (!clip.expires) return;
  await checkMP4(reader(db, id), clip.size);
  const result = await clips(db).updateOne({ _id: id, size: clip.size, expires: { $gt: new Date() } }, { $unset: { expires: 1 } });
  if (!result.matchedCount) throw incomplete();
}

function interval(range: string | null, size: number) {
  if (!range) return [0, size - 1];
  const matched = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!matched) return;
  const start = matched[1] ? Number(matched[1]) : Math.max(0, size - Number(matched[2]));
  const end = matched[2] && matched[1] ? Math.min(Number(matched[2]), size - 1) : size - 1;
  if (start <= end) return [start, end];
}

export async function streamClip(db: Db, id: string, request: Request) {
  const clip = await clips(db).findOne({ _id: id, expires: { $exists: false } }, { projection: { size: 1 } });
  if (!clip) return new Response(null, { status: 404 });
  const range = request.headers.get('range');
  const bounds = interval(range, clip.size);
  if (!bounds) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + clip.size } });
  const [start, end] = bounds;
  const headers = new Headers({
    'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1),
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
    'X-Robots-Tag': 'noindex',
  });
  if (range) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + clip.size);
  const read = reader(db, id);
  let offset = start;
  const body = request.method === 'HEAD' ? null : new ReadableStream({
    async pull(controller) {
      // Send the first block promptly, then batch sequential reads.
      const limit = (Math.floor(offset / block) + (offset === start ? 1 : 8)) * block;
      const next = Math.min(end + 1, limit);
      controller.enqueue(await read(offset, next));
      offset = next;
      if (offset > end) controller.close();
    },
  });
  return new Response(body, { status: range ? 206 : 200, headers });
}
