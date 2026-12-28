import { Binary, type Db } from 'mongodb';
import { z } from 'zod';
import { SocialError } from './providers';
import { maxVideoBytes, videoPartBytes } from './types';

type Clip = { _id: string; total: number; size: number; parts: Binary[]; expires?: Date };
const clips = (db: Db) => db.collection<Clip>('social_videos');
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
  const part = new Binary(new Uint8Array(await file.arrayBuffer()));
  if (!offset) {
    if (part.length() < 12 || Buffer.from(part.buffer.subarray(4, 8)).toString() !== 'ftyp') throw incomplete();
    await clips(db).createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    await clips(db).insertOne({ _id: id, total, size: file.size, parts: [part], expires: new Date(Date.now() + 86_400_000) });
  } else {
    const result = await clips(db).updateOne({ _id: id, total, size: offset, expires: { $gt: new Date() } },
      { $push: { parts: part }, $inc: { size: file.size } });
    if (!result.matchedCount) throw incomplete();
  }
}

function bytes(clip: Clip) {
  return Buffer.concat(clip.parts.map(p => p.buffer));
}

// Sanity check the MP4 top-level boxes, including non-fast-start exports.
// The browser decodes the preview and the provider performs final validation.
function checkMP4(data: Buffer) {
  let video = false, media = false;
  for (let at = 0; at < data.length;) {
    if (at + 8 > data.length) throw incomplete();
    const type = data.toString('latin1', at + 4, at + 8);
    let length = data.readUInt32BE(at) || data.length - at;
    if (length === 1) {
      if (at + 16 > data.length) throw incomplete();
      length = Number(data.readBigUInt64BE(at + 8));
      if (length < 16) throw incomplete();
    }
    if (length < 8 || at + length > data.length) throw incomplete();
    if (type === 'moov') {
      const moov = data.subarray(at + 8, at + length);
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
  const clip = await clips(db).findOne({ _id: id });
  if (!clip || clip.total !== clip.size) throw incomplete();
  if (!clip.expires) return;
  checkMP4(bytes(clip));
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
  const clip = await clips(db).findOne({ _id: id, expires: { $exists: false } });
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
  let offset = start;
  const body = request.method === 'HEAD' ? null : new ReadableStream({
    pull(controller) {
      const part = clip.parts[Math.floor(offset / videoPartBytes)].buffer;
      const from = offset % videoPartBytes;
      const chunk = part.subarray(from, from + Math.min(128 * 1024, end - offset + 1));
      controller.enqueue(chunk);
      offset += chunk.length;
      if (offset > end) controller.close();
    },
  });
  return new Response(body, { status: range ? 206 : 200, headers });
}
