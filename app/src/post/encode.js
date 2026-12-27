// Turns drawn frames into files, on this device: PNG, GIF (gifenc) and video (Mediabunny over the
// browser's own encoders). The post kit loads this file, and so both libraries, only when it makes something.
import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, CanvasSource, AudioBufferSource, QUALITY_HIGH, canEncodeVideo, canEncodeAudio, getFirstEncodableVideoCodec } from 'mediabunny';

const stop = (signal) => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
const breath = () => new Promise((r) => setTimeout(r)); // let the page paint and take a Cancel

export const png = (canvas) => new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/png'));

export async function gif({ canvas, fps, sec, frame, onProgress, signal }) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true }), out = GIFEncoder(), n = Math.round(sec * fps);
  for (let i = 0; i < n; i++) {
    stop(signal); frame(ctx, i / fps);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height), palette = quantize(data, 256);
    out.writeFrame(applyPalette(data, palette), canvas.width, canvas.height, { palette, delay: 1000 / fps });
    onProgress?.((i + 1) / n); await breath();
  }
  out.finish();
  return { blob: new Blob([out.bytes()], { type: 'image/gif' }), ext: 'gif' };
}

// MP4 (H.264 + AAC) where this browser can encode it, as the platforms expect; WebM otherwise.
// `audio` is an AudioBuffer of exactly the part to use, or null for a silent clip.
export async function video({ canvas, fps = 30, sec, frame, audio, onProgress, signal }) {
  const size = { width: canvas.width, height: canvas.height };
  let format, vc, ac;
  if (await canEncodeVideo('avc', size) && (!audio || await canEncodeAudio('aac'))) { format = new Mp4OutputFormat(); vc = 'avc'; ac = 'aac'; }
  else {
    vc = await getFirstEncodableVideoCodec(['vp9', 'vp8'], size); ac = 'opus';
    if (!vc || (audio && !(await canEncodeAudio('opus')))) throw new Error('NOVIDEO');
    format = new WebMOutputFormat();
  }
  const out = new Output({ format, target: new BufferTarget() });
  const vs = new CanvasSource(canvas, { codec: vc, bitrate: QUALITY_HIGH });
  out.addVideoTrack(vs, { frameRate: fps });
  let sound = null;
  if (audio) { const as = new AudioBufferSource({ codec: ac, bitrate: QUALITY_HIGH }); out.addAudioTrack(as); await out.start(); sound = as.add(audio); sound.catch(() => {}); }
  else await out.start();
  const ctx = canvas.getContext('2d'), n = Math.round(sec * fps);
  try {
    let last = performance.now();
    for (let i = 0; i < n; i++) {
      stop(signal); frame(ctx, i / fps);
      await vs.add(i / fps, 1 / fps);
      if (performance.now() - last > 50) { onProgress?.((i + 1) / n); await breath(); last = performance.now(); }
    }
    await sound;
    await out.finalize();
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
  return { blob: new Blob([out.target.buffer], { type: format.mimeType }), ext: vc === 'avc' ? 'mp4' : 'webm' };
}
