/**
 * Reads clips and makes the finished MP4 for the video editor, all on the
 * person's own device: nothing is uploaded until the post is saved. The media
 * library loads only when the editor opens.
 */
import { FPS, bitrateFor, clipLength, drawText, frameSize, offsetsOf, placeClip, textShows, totalLength, type Clip, type VideoEdit } from './videoEdit';

const RATE = 48_000;
const AUDIO_BITS = 160_000;

/** `code` is a message key in i18n/videoEditor.ts. */
export class VideoEditError extends Error {
  constructor(readonly code: 'errOpen' | 'errBrowser' | 'errSound' | 'errMake') {
    super(code);
  }
}

const lib = () => import('mediabunny');

/** Read a file's size and length. Throws errOpen when this browser cannot decode it. */
export async function readClip(file: Blob, name: string): Promise<Omit<Clip, 'id'>> {
  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') throw new VideoEditError('errBrowser');
  const m = await lib();
  const input = new m.Input({ formats: m.ALL_FORMATS, source: new m.BlobSource(file) });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || !(await video.canDecode())) throw new VideoEditError('errOpen');
    const audio = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration([video]);
    if (!(duration > 0)) throw new VideoEditError('errOpen');
    return {
      file,
      name,
      duration,
      width: await video.getDisplayWidth(),
      height: await video.getDisplayHeight(),
      hasAudio: !!audio && (await audio.canDecode()),
      start: 0,
      end: duration,
      muted: false,
    };
  } catch (e) {
    throw e instanceof VideoEditError ? e : new VideoEditError('errOpen');
  } finally {
    input.dispose();
  }
}

const sounds = (c: Clip) => c.hasAudio && !c.muted;

/** The kept part of a clip's sound, as exactly `frames` stereo samples. Silence when it has none. */
async function clipSound(m: Awaited<ReturnType<typeof lib>>, clip: Clip, frames: number): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.max(1, frames), RATE);
  if (sounds(clip)) {
    const input = new m.Input({ formats: m.ALL_FORMATS, source: new m.BlobSource(clip.file) });
    try {
      const track = await input.getPrimaryAudioTrack();
      // Joined at the source's own rate first: resampling small pieces clicks.
      let whole: AudioBuffer | null = null;
      if (track) {
        for await (const { buffer, timestamp } of new m.AudioBufferSink(track).buffers(clip.start, clip.end)) {
          whole ??= ctx.createBuffer(buffer.numberOfChannels, Math.ceil(clipLength(clip) * buffer.sampleRate) + 1, buffer.sampleRate);
          const at = Math.round((timestamp - clip.start) * buffer.sampleRate);
          for (let ch = 0; ch < Math.min(whole.numberOfChannels, buffer.numberOfChannels); ch++) {
            const data = buffer.getChannelData(ch).subarray(Math.max(0, -at));
            const to = Math.max(0, at);
            if (to < whole.length) whole.getChannelData(ch).set(data.subarray(0, whole.length - to), to);
          }
        }
      }
      if (whole) {
        const node = ctx.createBufferSource();
        node.buffer = whole;
        node.connect(ctx.destination);
        node.start(0);
      }
    } finally {
      input.dispose();
    }
  }
  return ctx.startRendering();
}

/** Make the MP4. `onProgress` gets 0 to 1. Aborting throws an AbortError. */
export async function exportVideo(
  edit: VideoEdit,
  opts: { font: string; signal: AbortSignal; onProgress: (p: number) => void },
): Promise<File> {
  const m = await lib();
  const { clips, texts, fill } = edit;
  const { width, height } = frameSize(edit.shape, clips[0]);
  const bitrate = bitrateFor(width, height);
  if (!(await m.canEncodeVideo('avc', { width, height, bitrate }))) throw new VideoEditError('errBrowser');
  const withSound = clips.some(sounds);
  if (withSound && !(await m.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE, bitrate: AUDIO_BITS }))) {
    throw new VideoEditError('errSound');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new VideoEditError('errBrowser');

  const target = new m.BufferTarget();
  const output = new m.Output({ format: new m.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const video = new m.CanvasSource(canvas, { codec: 'avc', bitrate });
  output.addVideoTrack(video, { frameRate: FPS });
  const audio = withSound ? new m.AudioBufferSource({ codec: 'aac', bitrate: AUDIO_BITS }) : null;
  if (audio) output.addAudioTrack(audio);

  const offsets = offsetsOf(clips);
  const frames = Math.max(1, Math.round(totalLength(clips) * FPS));
  /** First frame of clip i, so no frame is lost or doubled at a join. */
  const firstFrame = (i: number) => (i >= clips.length ? frames : Math.min(frames, Math.ceil(offsets[i] * FPS - 1e-6)));

  try {
    await output.start();
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      if (audio) {
        const begin = Math.round(offsets[i] * RATE);
        await audio.add(await clipSound(m, clip, Math.round((offsets[i] + clipLength(clip)) * RATE) - begin));
      }
      opts.signal.throwIfAborted();
      const input = new m.Input({ formats: m.ALL_FORMATS, source: new m.BlobSource(clip.file) });
      try {
        const track = await input.getPrimaryVideoTrack();
        if (!track) throw new VideoEditError('errOpen');
        const from = firstFrame(i);
        const times = Array.from({ length: firstFrame(i + 1) - from }, (_, k) => clip.start + (from + k) / FPS - offsets[i]);
        const box = placeClip(clip.width, clip.height, width, height, fill);
        let n = from;
        let drawn = false;
        for await (const sample of new m.VideoSampleSink(track).samplesAtTimestamps(times)) {
          opts.signal.throwIfAborted();
          // No sample (a gap in the file): the text still moves on, over black.
          if (sample || !drawn) {
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, width, height);
          }
          sample?.draw(ctx, box.x, box.y, box.w, box.h);
          sample?.close();
          drawn = !!sample;
          for (const t of texts) if (t.text.trim() && textShows(t, n / FPS)) drawText(ctx, t, width, height, opts.font);
          await video.add(n / FPS, 1 / FPS);
          n++;
          if (n % 5 === 0) opts.onProgress(n / frames);
        }
      } finally {
        input.dispose();
      }
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    if (opts.signal.aborted || e instanceof VideoEditError) throw e;
    console.error('[video editor]', e);
    throw new VideoEditError('errMake');
  }
  if (!target.buffer) throw new VideoEditError('errMake');
  opts.onProgress(1);
  const base = (clips[0].name || 'video').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/-edited$/, '');
  return new File([target.buffer], `${base}-edited.mp4`, { type: 'video/mp4' });
}
