import { useEffect, useState } from 'react';
import { getClip } from '../state/db.js';
import { decodeBlob } from '../audio/wav.js';
import { t } from '../i18n.js';

// Peaks per clip, decoded once. Decoding a song unpacks it to raw samples (tens of MB), so clips are
// decoded ONE at a time, a clip asked for twice is decoded once, and one nobody is showing any more
// is skipped when its turn comes. ponytail: peaks live in memory for the session — store them beside
// the clip if reopening big albums ever feels slow.
const cache = new Map(), pending = new Map(), wanted = new Map();
let chain = Promise.resolve();

async function computePeaks(clipId, buckets = 160) {
  if (!wanted.get(clipId)) return null;
  const blob = await getClip(clipId); if (!blob) return null;
  const ch = (await decodeBlob(blob)).getChannelData(0);
  const step = Math.floor(ch.length / buckets) || 1;
  const peaks = new Float32Array(buckets);
  for (let b = 0; b < buckets; b++) { let max = 0; const s = b * step; for (let i = 0; i < step; i++) { const v = Math.abs(ch[s + i] || 0); if (v > max) max = v; } peaks[b] = max; }
  cache.set(clipId, peaks);
  return peaks;
}
function peaksFor(clipId) {
  if (cache.has(clipId)) return Promise.resolve(cache.get(clipId));
  if (!pending.has(clipId)) {
    const job = chain.then(() => computePeaks(clipId)).finally(() => pending.delete(clipId));
    chain = job.catch(() => {});
    pending.set(clipId, job);
  }
  return pending.get(clipId);
}

// Compact waveform for a clip. `progress` (0..1) fills the played portion; onSeek(frac) on click.
export default function Waveform({ clipId, progress = 0, onSeek }) {
  const [peaks, setPeaks] = useState(cache.get(clipId) || null);
  useEffect(() => {
    let cancelled = false;
    wanted.set(clipId, (wanted.get(clipId) || 0) + 1);
    setPeaks(cache.get(clipId) || null);
    if (!cache.has(clipId)) peaksFor(clipId).then((p) => { if (!cancelled && p) setPeaks(p); }).catch(() => {});
    return () => { cancelled = true; wanted.set(clipId, Math.max(0, (wanted.get(clipId) || 1) - 1)); };
  }, [clipId]);

  const W = 300, H = 34, n = peaks?.length || 0, bw = n ? W / n : 0;
  const playedX = W * Math.max(0, Math.min(1, progress));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('Waveform — click to play from that point')} style={{ width: '100%', height: 34, cursor: onSeek ? 'pointer' : 'default', display: 'block', margin: '6px 0' }}
      onClick={onSeek ? (e) => { const r = e.currentTarget.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); onSeek(f); } : undefined}>
      {peaks
        ? [...peaks].map((v, i) => { const h = Math.max(1, v * (H - 2)); const x = i * bw; return <rect key={i} x={x} y={(H - h) / 2} width={Math.max(0.6, bw - 0.5)} height={h} fill={x < playedX ? 'var(--accent)' : 'var(--line)'} />; })
        : <rect x="0" y={H / 2 - 1} width={W} height="2" fill="var(--line)" />}
    </svg>
  );
}
