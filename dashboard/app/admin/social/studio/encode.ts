import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { Story } from '@/lib/social/stories';
import { Film } from './film';

const { W: width, H: height, FPS: framerate, seconds } = Film;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const frameTime = (index: number) => Math.round(index * 1_000_000 / framerate);
const audioTime = (index: number) => Math.round(index * 1024 * 1_000_000 / 48000);

// The two original effects tracks are 48 kHz stereo AAC with ADTS headers.
// Keep the original packets so the browser only needs an H.264 encoder.
async function effects(mode: Story['mode'], signal: AbortSignal) {
  const response = await fetch(mode === 'flat' ? '/social/flat.aac' : '/social/ride.aac', { signal });
  const data = new Uint8Array(await response.arrayBuffer());
  const frames = [];
  for (let at = 0; at < data.length;) {
    const bytes = (data[at + 3] & 3) * 2048 + (data[at + 4] << 3) + (data[at + 5] >> 5);
    if (data[at] !== 255 || (data[at + 1] & 0xf0) !== 0xf0 || bytes < 8 || at + bytes > data.length) {
      throw new Error('Could not read the sound effects.');
    }
    frames.push(data.subarray(at + 7, at + bytes));
    at += bytes;
  }
  if (audioTime(frames.length) !== seconds * 1_000_000) throw new Error('Incomplete sound effects.');
  return frames;
}

async function configuration() {
  if ('VideoEncoder' in window && 'VideoFrame' in window) {
    for (const codec of ['avc1.420028', 'avc1.4d0028', 'avc1.640028']) {
      const config: VideoEncoderConfig = {
        codec, width, height, framerate, bitrate: 5_000_000, avc: { format: 'avc' }, latencyMode: 'realtime',
      };
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    }
  }
  throw new Error('Use desktop Chrome or Edge with H.264 encoding, or upload an MP4.');
}

export async function encode(story: Story, progress: (percent: number) => void, signal: AbortSignal) {
  const [config, audio] = await Promise.all([configuration(), effects(story.mode, signal),
    document.fonts.load('700 48px "Outfit Variable"')]);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target, video: { codec: 'avc', width, height, frameRate: framerate },
    audio: { codec: 'aac', sampleRate: 48000, numberOfChannels: 2 },
    fastStart: 'in-memory', firstTimestampBehavior: 'offset',
  });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const total = framerate * seconds;
  let error: unknown, count = 0, sample = 0;
  const encoder = new VideoEncoder({
    output(chunk, meta) {
      try {
        muxer.addVideoChunk(chunk, meta);
        count++;
        while (sample < audio.length && audioTime(sample) < frameTime(count)) {
          muxer.addAudioChunkRaw(audio[sample], 'key', audioTime(sample), audioTime(sample + 1) - audioTime(sample));
          sample++;
        }
      } catch (e) { error = e; }
    },
    error(e) { error = e; },
  });
  try {
    encoder.configure(config);
    for (let i = 0; i < total; i++) {
      while (encoder.encodeQueueSize > 6 && !error && !signal.aborted) await pause(9);
      signal.throwIfAborted();
      if (error) throw error;
      Film.render(canvas, story, i / framerate);
      const frame = new VideoFrame(canvas, { timestamp: frameTime(i), duration: frameTime(i + 1) - frameTime(i) });
      try { encoder.encode(frame, { keyFrame: i % 60 === 0 }); } finally { frame.close(); }
      if (i % 5 === 0) {
        progress(Math.floor(100 * i / total));
        await pause(0);
      }
    }
    await encoder.flush();
    signal.throwIfAborted();
    if (error || count !== total || sample !== audio.length) throw new Error('Encoding stopped early. Try again.');
    muxer.finalize();
    return new File([target.buffer], 'immo-wien.mp4', { type: 'video/mp4' });
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    canvas.width = 1;
  }
}
