// What a file IS, read from its first bytes — never from its name or the type it claims. Files in the
// backup folder can come from an agent, so they are outside data (house standard 22).
const at = (b, i, s) => [...s].every((c, j) => b[i + j] === c.charCodeAt(0));

// An audio mime for bytes that start like a known audio file, else null.
export function sniffAudio(bytes) {
  let i = 0; while (i < bytes.length - 12 && bytes[i] === 0) i++; // some MP3s open with zero padding
  const b = i ? bytes.subarray(i) : bytes;
  if (at(b, 0, 'ID3')) return 'audio/mpeg';
  if (at(b, 0, 'RIFF') && at(b, 8, 'WAVE')) return 'audio/wav';
  if (at(b, 0, 'fLaC')) return 'audio/flac';
  if (at(b, 0, 'OggS')) return 'audio/ogg';
  if (at(b, 4, 'ftyp')) return 'audio/mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';  // ADTS
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg'; // bare MPEG frame
  return null;
}

export const MAX_AUDIO_BYTES = 500e6; // ponytail: one cap for every kind; split per kind when pictures and video arrive

// The blob re-made with the type its bytes show, or null when it is not audio or is too large.
export async function audioFile(blob) {
  if (!blob || !blob.size || blob.size > MAX_AUDIO_BYTES) return null;
  const type = sniffAudio(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()));
  return type ? new Blob([blob], { type }) : null;
}

export const isPdf = async (blob) => at(new Uint8Array(await blob.slice(0, 5).arrayBuffer()), 0, '%PDF-');
