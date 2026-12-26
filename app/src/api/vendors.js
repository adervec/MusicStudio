// The services that can make a song besides ElevenLabs (a track with no `vendor` is ElevenLabs).
// A song carries `vendor` and `gModel` (that vendor's model id); nothing switches vendor by itself.
import { LYRIA_MODELS, isGoogle, lyriaModel, composeLyria } from './google.js';
import { FAL_MODELS, isFal, falModel, falCost, composeFal } from './fal.js';

export const SONG_MODELS = [
  ...LYRIA_MODELS.map((m) => ({ ...m, vendor: 'google', minSec: 30, name: 'Google ' + m.label })),
  ...FAL_MODELS.map((m) => ({ ...m, vendor: 'fal', name: 'fal.ai ' + m.label })),
];
// → null for ElevenLabs, else { key, service, model, usd (one take), compose(tk, apiKey, where) }
export function songVendor(tk) {
  if (isGoogle(tk)) { const m = lyriaModel(tk); return { key: 'google', service: 'Google', model: SONG_MODELS.find((x) => x.vendor === 'google' && x.id === m.id), usd: m.usd, compose: composeLyria }; }
  if (isFal(tk)) { const m = falModel(tk); return { key: 'fal', service: 'fal.ai', model: SONG_MODELS.find((x) => x.vendor === 'fal' && x.id === m.id), usd: falCost(tk), compose: composeFal }; }
  return null;
}
