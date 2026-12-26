// fal.ai's music models, browser-direct with the reader's own key (the third vendor). Shapes per
// fal's queue and model pages, read 2026-12-26. A job is submitted, then polled; what was
// submitted is saved at once (settings 'falPending'), so a reload picks the job up instead of
// paying for it again.
import { recordUsage, getSetting, setSetting } from '../state/db.js';
import { t } from '../i18n.js';

const QUEUE = 'https://queue.fal.run'; // the ONLY place the key is sent
const sec = (tk, m) => Math.max(m.minSec, Math.min(m.maxSec, Math.round((tk.lengthMs || 60000) / 1000)));
const words = (tk) => (!tk.instrumental && (tk.lyrics || '').trim()) || '';
// Prices checked 2026-12-26. usd(tk) is the price of ONE take of this song.
export const FAL_MODELS = [
  { id: 'fal-ai/ace-step', label: 'ACE-Step', minSec: 5, maxSec: 240, usd: (tk, m) => 0.0002 * sec(tk, m),
    // with no lyrics of your own, the prompt-to-audio variant writes them
    path: (tk) => (tk.instrumental || words(tk) ? 'fal-ai/ace-step' : 'fal-ai/ace-step/prompt-to-audio'),
    input: (tk, m) => (tk.instrumental || words(tk) ? { tags: tk.prompt || '', lyrics: words(tk) || '[inst]', duration: sec(tk, m) } : { prompt: tk.prompt || '', duration: sec(tk, m) }) },
  { id: 'minimax/music-3', label: 'MiniMax Music 3', minSec: 10, maxSec: 300, usd: (tk, m) => 0.002 * sec(tk, m),
    input: (tk, m) => { if (!tk.instrumental && !words(tk)) throw new Error(t('MiniMax needs lyrics: write some, or tick Instrumental.')); return { prompt: tk.prompt || '', lyrics: words(tk) || '[instrumental]', duration: sec(tk, m) }; } },
  { id: 'mureka/v9.5/generate/song', label: 'Mureka 9.5', minSec: 120, maxSec: 300, usd: (tk) => (words(tk) ? 0.15 : 0.5),
    input: (tk, m) => { if (tk.instrumental) throw new Error(t('Mureka makes songs with vocals: pick another model for an instrumental.')); return { ...(words(tk) ? { lyrics: words(tk).slice(0, 5000), prompt: (tk.prompt || '').slice(0, 1024) } : { prompt: (tk.prompt || '').slice(0, 2000) }), duration: sec(tk, m) }; } },
  { id: 'fal-ai/stable-audio-25/text-to-audio', label: 'Stable Audio 2.5', minSec: 5, maxSec: 190, usd: () => 0.2, instrumentalOnly: true,
    input: (tk, m) => ({ prompt: tk.prompt || '', seconds_total: sec(tk, m) }) },
];
export const isFal = (tk) => tk?.vendor === 'fal';
export const falModel = (tk) => FAL_MODELS.find((m) => m.id === tk?.gModel) || FAL_MODELS[0];
export const falCost = (tk) => { const m = falModel(tk); return m.usd(tk, m); };
export const falRequest = (tk) => { const m = falModel(tk); return { path: m.path ? m.path(tk) : m.id, input: m.input(tk, m) }; };
// The result → the audio's address. Only https on fal.media is ever fetched (the page policy allows nothing else).
export function falAudioUrl(json) {
  const a = json?.audio, raw = typeof a === 'string' ? a : a?.url || json?.songs?.[0]?.audio?.url;
  let u; try { u = new URL(raw); } catch { throw new Error(t('fal.ai returned no audio.')); }
  if (u.protocol !== 'https:' || !(u.hostname === 'fal.media' || u.hostname.endsWith('.fal.media'))) throw new Error(t('fal.ai sent the audio from an unexpected address, so it was not fetched.'));
  return u.href;
}
// A job's own addresses come back from fal; they are used only when they point at the queue itself.
export const onQueue = (u) => { try { return new URL(u).origin === QUEUE ? u : null; } catch { return null; } };

const hdr = (key) => ({ Authorization: `Key ${key}`, 'Content-Type': 'application/json' });
async function fail(r, key) {
  let msg = ''; try { const e = await r.json(); msg = typeof e?.detail === 'string' ? e.detail : Array.isArray(e?.detail) ? e.detail.map((x) => x.msg).join('; ') : e?.error || e?.message || ''; } catch { /* not JSON */ }
  msg = String(msg).split(key).join('…').slice(0, 300); // a key never rides along in an error
  if (r.status === 401 || r.status === 403) return new Error(t('fal.ai refused the key{message}', { message: msg ? ': ' + msg : '' }));
  if (r.status === 429) return new Error(t('fal.ai rate limit reached, or the balance is empty.'));
  return new Error(msg || t('fal.ai error {status}', { status: r.status }));
}

const PENDING = 'falPending', DAY = 864e5;
const pending = async () => ((await getSetting(PENDING, [])) || []).filter((j) => j && Date.now() - j.at < DAY);
const drop = async (id) => setSetting(PENDING, (await pending()).filter((j) => j.id !== id));
// Tracks with a job still out, for the app to pick up after a reload: [{ projectId, trackId }].
export const falWaiting = async () => (await pending()).map(({ projectId, trackId }) => ({ projectId, trackId }));

// One song → { blob, songId: null, meta: {} }. `where` = { projectId, trackId }. ponytail: polls every 3 s
// for up to 20 minutes; switch to fal's status stream if songs start taking longer.
export async function composeFal(tk, apiKey, where, { wait = 3000, tries = 400 } = {}) {
  const key = (apiKey || '').trim(), m = falModel(tk);
  let job = (await pending()).find((j) => j.trackId === where.trackId && j.model === m.id);
  if (!job) {
    const { path, input } = falRequest(tk);
    const r = await fetch(`${QUEUE}/${path}`, { method: 'POST', headers: hdr(key), body: JSON.stringify(input) });
    if (!r.ok) throw await fail(r, key);
    const s = await r.json(), status = onQueue(s.status_url), response = onQueue(s.response_url);
    if (!status || !response) throw new Error(t('fal.ai error {status}', { status: 'queue' }));
    job = { id: String(s.request_id || status), ...where, model: m.id, status, response, usd: m.usd(tk, m), ms: sec(tk, m) * 1000, at: Date.now() };
    await setSetting(PENDING, [...(await pending()), job]);
  }
  try {
    for (let i = 0; ; i++) {
      const r = await fetch(job.status, { headers: hdr(key) });
      if (r.status === 401 || r.status === 403) { const e = await fail(r, key); e.keep = true; throw e; } // a wrong key: the job itself may be fine
      if (!r.ok) throw await fail(r, key);
      const st = await r.json();
      if (st.status === 'COMPLETED') { if (st.error) throw new Error(String(st.error).slice(0, 300)); break; }
      if (i >= tries) { const e = new Error(t('fal.ai is still working on this song. Press Generate again later to pick it up: it will not be charged twice.')); e.keep = true; throw e; }
      await new Promise((res) => setTimeout(res, wait));
    }
    const r = await fetch(job.response, { headers: hdr(key) });
    if (!r.ok) throw await fail(r, key);
    const a = await fetch(falAudioUrl(await r.json())); // a public file: no key goes with it
    if (!a.ok) throw new Error(t('fal.ai error {status}', { status: a.status }));
    const blob = await a.blob();
    await recordUsage({ kind: 'music', vendor: 'fal', model: m.label, source: 'compose', ms: job.ms, costUsd: job.usd });
    globalThis.dispatchEvent?.(new Event('musicstudio:spent'));
    await drop(job.id);
    return { blob, songId: null, meta: {} };
  } catch (e) { if (!e.keep && e.name !== 'TypeError') await drop(job.id); throw e; } // a dropped connection keeps the job for the next try
}
