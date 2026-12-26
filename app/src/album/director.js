// The cowork "director" channel: the reader asks an AI for words (a prompt, lyrics, captions, a
// shot list) for one song or album; the answers come back as rows to review. Pure; tested in
// ../audio/wav.test.mjs. A reply is outside text (an agent wrote it): only known asks, only
// strings, capped. Nothing here spends money, and every field it fills can be typed by hand.
export const ASK_KINDS = ['prompt', 'lyrics', 'captions', 'shots'];
const CAP = { prompt: 4100, lyrics: 8000, captions: 8000, shots: 8000 };
const find = (projects, a) => { const p = (projects || []).find((x) => x.id === a.projectId); return p ? { p, tk: a.trackId ? (p.tracks || []).find((x) => x.id === a.trackId) : null } : null; };
// An ask still stands if its album exists and, for a prompt or lyrics, its song does and is music.
const stands = (projects, a) => { const f = find(projects, a); return !!f && ASK_KINDS.includes(a.kind) && (a.trackId ? !!f.tk : true) && (a.kind === 'prompt' || a.kind === 'lyrics' ? f.tk?.type === 'music' : true); };
export const liveAsks = (asks, projects) => (Array.isArray(asks) ? asks : []).filter((a) => a && typeof a.id === 'string' && stands(projects, a));

export function directorPayload(asks, projects) {
  return { asks: liveAsks(asks, projects).map((a) => {
    const { p, tk } = find(projects, a);
    return { id: a.id, kind: a.kind, note: a.note || '',
      album: { title: p.title || '', artist: p.artist || '', description: p.description || '', songs: (p.tracks || []).map((x) => x.title || '') },
      song: tk ? { title: tk.title || '', prompt: tk.prompt || '', lyrics: tk.lyrics || '', lengthSec: Math.round((tk.lengthMs || 0) / 1000), instrumental: !!tk.instrumental } : null };
  }) };
}
// Reply → one row per ask that got a usable answer: [{ id, ask, text }].
export function directorRows(reply, asks, projects) {
  const live = liveAsks(asks, projects), seen = new Set(), rows = [];
  for (const r of Array.isArray(reply?.answers) ? reply.answers.slice(0, 200) : []) {
    const ask = live.find((a) => a.id === r?.askId);
    if (!ask || seen.has(ask.id) || typeof r.text !== 'string' || !r.text.trim()) continue;
    seen.add(ask.id); rows.push({ id: ask.id, ask, text: r.text.trim().slice(0, CAP[ask.kind]) });
  }
  return rows;
}
// Accepted rows → changes for the app: a prompt or lyrics replaces the field; captions and shot
// lists are added to the notes of the song (or the album).
export const directorChanges = (rows, acceptedIds, heading = (k) => k) => rows.filter((r) => !acceptedIds || acceptedIds.includes(r.id)).map((r) => (
  r.ask.kind === 'prompt' || r.ask.kind === 'lyrics'
    ? { projectId: r.ask.projectId, trackId: r.ask.trackId, field: r.ask.kind, value: r.text }
    : { projectId: r.ask.projectId, trackId: r.ask.trackId || null, field: 'notes', append: `${heading(r.ask.kind)}\n${r.text}` }));
// Apply changes to one album → [next album, what to put back for undo].
export function applyChanges(p, changes) {
  const undo = []; let next = p;
  for (const c of changes.filter((x) => x.projectId === p.id)) {
    const cur = c.trackId ? (next.tracks || []).find((tk) => tk.id === c.trackId) : next; if (!cur) continue;
    const value = 'append' in c ? [cur.notes, c.append].filter(Boolean).join('\n\n') : c.value;
    undo.unshift({ projectId: p.id, trackId: c.trackId || null, field: c.field, value: cur[c.field] ?? '' });
    next = c.trackId ? { ...next, tracks: next.tracks.map((tk) => (tk.id === c.trackId ? { ...tk, [c.field]: value } : tk)) } : { ...next, [c.field]: value };
  }
  return [next, undo];
}
