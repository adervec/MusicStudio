// Google's Lyria song models through the Gemini API, browser-direct with the reader's own key
// (the second vendor beside ./elevenlabs.js). Shapes per Google's music-generation page, read
// 2026-12-23: one request, the audio comes back inline as base64. There is no length, seed or
// lyrics parameter — all three are wording in the prompt.
import { recordUsage } from '../state/db.js';
import { t } from '../i18n.js';

const HOST = 'https://generativelanguage.googleapis.com'; // the ONLY place the key is ever sent
// Prices checked 2026-12-23 (paid tier only). Newest LAST: 3.5 is the default until 4 has settled.
export const LYRIA_MODELS = [
  { id: 'lyria-3.5', label: 'Lyria 3.5', usd: 0.08, maxSec: 180 },
  { id: 'lyria-4', label: 'Lyria 4', usd: 0.10, maxSec: 300 },
];
export const lyriaModel = (tk) => LYRIA_MODELS.find((m) => m.id === tk?.gModel) || LYRIA_MODELS[0];
export const isGoogle = (tk) => tk?.vendor === 'google';

// ── Pure (tested in ../audio/wav.test.mjs) ──
export function lyriaPrompt(tk) {
  const sec = Math.min(lyriaModel(tk).maxSec, Math.round((tk.lengthMs || 60000) / 1000));
  const lyrics = !tk.instrumental && (tk.lyrics || '').trim();
  return [(tk.prompt || '').trim(), `About ${sec} seconds long.`, tk.instrumental ? 'Instrumental only, no vocals.' : '', lyrics ? `Use these lyrics:\n${lyrics}` : ''].filter(Boolean).join('\n\n');
}
// The reply → { b64, mime }, or an Error that says why there is no audio (blocked requests are not billed).
export function lyriaAudio(json) {
  const parts = json?.candidates?.[0]?.content?.parts || [];
  const a = parts.map((p) => p.inlineData || p.inline_data).find((d) => d?.data);
  if (a) return { b64: a.data, mime: a.mimeType || a.mime_type || 'audio/mpeg' };
  const why = json?.promptFeedback?.blockReason || json?.prompt_feedback?.block_reason || json?.candidates?.[0]?.finishReason || json?.candidates?.[0]?.finish_reason;
  throw new Error(why ? t('Google declined this song ({reason}). Nothing was charged.', { reason: String(why).slice(0, 60) }) : t('Google returned no audio.'));
}

async function fail(r, key) {
  let msg = ''; try { msg = (await r.json())?.error?.message || ''; } catch { /* not JSON */ }
  msg = msg.split(key).join('…').slice(0, 300); // a key never rides along in an error
  if (r.status === 401 || r.status === 403 || /API key/i.test(msg)) return new Error(t('Google refused the key: {message}', { message: msg || r.status }));
  if (r.status === 429) return new Error(t('Google rate limit or quota reached (Lyria needs a paid-tier key).'));
  return new Error(msg || t('Google error {status}', { status: r.status }));
}
const hdr = (key) => ({ 'x-goog-api-key': key, 'Content-Type': 'application/json' }); // header only, never ?key=

export async function testGoogleKey(apiKey) {
  const key = (apiKey || '').trim();
  const r = await fetch(`${HOST}/v1beta/models?pageSize=1`, { headers: hdr(key) });
  if (!r.ok) throw await fail(r, key);
}

// One song → { blob, songId: null, meta: {} } (the shape the queue already takes from ElevenLabs).
export async function composeLyria(tk, apiKey) {
  const key = (apiKey || '').trim(), m = lyriaModel(tk);
  const r = await fetch(`${HOST}/v1beta/models/${m.id}:generateContent`, { method: 'POST', headers: hdr(key), signal: AbortSignal.timeout(300000),
    body: JSON.stringify({ contents: [{ parts: [{ text: lyriaPrompt(tk) }] }] }) });
  if (!r.ok) throw await fail(r, key);
  const { b64, mime } = lyriaAudio(await r.json());
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  await recordUsage({ kind: 'music', vendor: 'google', model: m.id, source: 'compose', ms: tk.lengthMs || 60000, costUsd: m.usd });
  globalThis.dispatchEvent?.(new Event('musicstudio:spent'));
  return { blob: new Blob([bytes], { type: /wav/i.test(mime) ? 'audio/wav' : 'audio/mpeg' }), songId: null, meta: {} };
}
