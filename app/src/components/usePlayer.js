import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getClip, getSetting, setSetting } from '../state/db.js';
import { toast } from '../ui.jsx';
import { t } from '../i18n.js';

// ONE app-wide player (like a streaming site's mini-player): a queue of tracks that keeps playing
// across navigation, editable (play any item, remove, reorder, add next / add to end, clear upcoming),
// with shuffle and repeat (off / all / one). Every view calls usePlayer() and gets the same instance;
// <PlayerBar> shows it. The queue is the play order itself — shuffle reorders what's upcoming and
// un-shuffle restores the original order.
// The position (changes ~4×/s while playing) is a separate context, usePlayerTime(), so only the seek
// bar and the playing track's waveform re-render with it — not every list that shows a ▶ button.
const Ctx = createContext(null), TimeCtx = createContext({ cur: 0, dur: 0 });
export const usePlayer = () => useContext(Ctx);
export const usePlayerTime = () => useContext(TimeCtx);

const shuffled = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// The player itself: plain state + an <audio>, with `set` mirroring what the UI shows into React.
function makePlayer(set) {
  const audio = typeof Audio !== 'undefined' ? new Audio() : null;
  const s = { queue: [], index: -1, orig: null, token: 0, lookup: null, shuffle: false, repeat: 'off', vol: 1, want: false, busy: false, loaded: null, url: null };
  const setQ = (q) => { s.queue = q; set.queue(q); };
  const setI = (i) => { s.index = i; set.index(i); };
  const setWant = (v) => { s.want = v; set.paused(!v); }; // want = "should be sounding"
  // The queue holds snapshots; a track regenerated, re-linked or given another take since it was
  // queued plays its CURRENT audio, so the title shown and the sound always match.
  const live = (x) => (x ? { ...x, ...(s.lookup?.(x.id)?.track || {}) } : null);
  const sig = (tk) => `${tk.clipId}:${tk.sizeBytes || 0}:${tk.durationMs || 0}`;
  const applyVol = (tk) => { if (audio) audio.volume = Math.max(0, Math.min(1, (tk?.gain ?? 1) * s.vol)); }; // ponytail: <audio>.volume tops out at 100% — a boost above that is applied on export only
  // Tracks that are in the library when queued are marked, so the queue can drop them if they get deleted.
  const ready = (list) => (list || []).filter((tk) => tk?.clipId).map((tk) => (s.lookup?.(tk.id) && !tk._lib ? { ...tk, _lib: true } : tk));

  async function load(i, { autoplay = true, frac = 0 } = {}) {
    const entry = s.queue[i], tk = live(entry);
    if (!tk?.clipId || !audio) return;
    const my = ++s.token;
    s.busy = true; audio.pause(); // never let the previous song keep playing under the new title
    setI(i); set.playing(tk.id); set.time({ cur: 0, dur: 0 }); setWant(autoplay);
    const blob = await getClip(tk.clipId);
    if (s.token !== my) return; // a newer load (even of the same index in a new queue) won the race
    if (!blob) { s.busy = false; return removeAt(s.queue.indexOf(entry)); } // clip gone — it leaves the queue
    if (s.url) URL.revokeObjectURL(s.url);
    s.url = URL.createObjectURL(blob);
    audio.src = s.url; s.loaded = { id: tk.id, sig: sig(tk) }; applyVol(tk);
    if (frac > 0 && tk.durationMs) audio.currentTime = (tk.durationMs / 1000) * Math.min(frac, 0.999);
    if (autoplay) { try { await audio.play(); } catch { if (s.token === my) setWant(false); } }
    if (s.token === my) s.busy = false;
  }
  function stop() {
    s.token++; s.busy = false; s.loaded = null; s.orig = null;
    if (audio) audio.pause();
    setQ([]); setI(-1); set.playing(null); setWant(false); set.time({ cur: 0, dur: 0 });
  }
  function togglePause() {
    if (!audio || s.index < 0) return;
    if (audio.ended || (audio.paused && audio.currentTime >= (audio.duration || Infinity) - 0.05)) return load(s.index);
    if (audio.paused) { setWant(true); audio.play().catch(() => setWant(false)); } else { setWant(false); audio.pause(); }
  }
  // Replace the queue with `list`, starting at its item `start`.
  function playQueue(list, start = 0, opts) {
    const r = ready(list); if (!r.length) return;
    const at = Math.max(0, Math.min(start, r.length - 1));
    if (s.shuffle) { s.orig = r; setQ([r[at], ...shuffled(r.filter((_, i) => i !== at))]); load(0, opts); }
    else { s.orig = null; setQ(r); load(at, opts); }
  }
  // Play `tk` within `list` — or pause/resume when it is already the one playing. `frac` starts part-way in.
  function play(tk, list, { frac = 0 } = {}) {
    if (s.queue[s.index]?.id === tk.id) { if (frac > 0) { seek(frac * (audio?.duration || (tk.durationMs || 0) / 1000)); if (!s.want) togglePause(); return; } return togglePause(); }
    const r = (list?.length ? list : [tk]).filter((x) => x?.clipId);
    playQueue(r, Math.max(0, r.findIndex((x) => x.id === tk.id)), { frac });
  }
  function next(auto = false) {
    let i = s.index + 1;
    if (i >= s.queue.length) {
      if (s.repeat === 'all' && s.queue.length) i = 0;
      else { if (auto) setWant(false); return; } // end of queue: stay on the last track, paused
    }
    load(i);
  }
  function prev() {
    if (audio && audio.currentTime > 3) { audio.currentTime = 0; return; }
    let i = s.index - 1;
    if (i < 0) i = s.repeat === 'all' ? s.queue.length - 1 : 0;
    load(i);
  }
  function seek(sec) { if (audio && Number.isFinite(sec)) { audio.currentTime = sec; set.time({ cur: sec, dur: audio.duration || 0 }); } }
  function toggleShuffle() {
    s.shuffle = !s.shuffle; set.shuffle(s.shuffle);
    const q = s.queue, i = s.index; if (!q.length) return;
    const cur = q[i];
    if (s.shuffle) { s.orig = q; setQ([...q.slice(0, i + 1), ...shuffled(q.slice(i + 1))]); }
    else if (s.orig) { const o = s.orig; s.orig = null; setQ(o); setI(Math.max(0, o.findIndex((x) => x.id === cur?.id))); }
  }
  function cycleRepeat() { s.repeat = s.repeat === 'off' ? 'all' : s.repeat === 'all' ? 'one' : 'off'; set.repeat(s.repeat); }
  function setVolume(v) { s.vol = Math.max(0, Math.min(1, +v || 0)); set.volume(s.vol); applyVol(live(s.queue[s.index])); setSetting('playerVolume', s.vol).catch(() => {}); }

  // ── Queue editing ──
  function enqueue(list, { next: asNext = false } = {}) {
    const r = ready(list); if (!r.length) return;
    if (!s.queue.length) return playQueue(r, 0);
    const q = [...s.queue]; q.splice(asNext ? s.index + 1 : q.length, 0, ...r); setQ(q); s.orig = null;
    toast(asNext ? t.n('{n} song plays next', '{n} songs play next', r.length) : t.n('{n} song added to the queue', '{n} songs added to the queue', r.length));
  }
  function removeAt(i) {
    const q = [...s.queue]; if (i < 0 || i >= q.length) return;
    q.splice(i, 1); s.orig = null;
    if (!q.length) return stop();
    setQ(q);
    if (i < s.index) setI(s.index - 1);
    else if (i === s.index) load(Math.min(i, q.length - 1), { autoplay: s.want }); // a paused player stays paused
  }
  function moveItem(i, d) {
    const q = [...s.queue], j = i + d; if (j < 0 || j >= q.length) return;
    [q[i], q[j]] = [q[j], q[i]]; setQ(q); s.orig = null;
    if (s.index === i) setI(j); else if (s.index === j) setI(i);
  }
  function clearUpcoming() { setQ(s.queue.slice(0, s.index + 1)); s.orig = null; }
  // The library changed: tracks deleted from it leave the queue (the rest keeps playing), and the
  // current one is reloaded if its audio was replaced (regenerated, another take chosen, re-linked).
  function sync() {
    const gone = (x) => x._lib && !s.lookup?.(x.id);
    if (s.queue.some(gone)) {
      const curGone = s.index >= 0 && gone(s.queue[s.index]);
      const at = s.queue.slice(0, Math.max(0, s.index)).filter((x) => !gone(x)).length;
      const q = s.queue.filter((x) => !gone(x)); s.orig = null;
      if (!q.length) return stop();
      setQ(q);
      if (curGone) return load(Math.min(at, q.length - 1), { autoplay: s.want });
      setI(at);
    }
    const now = live(s.queue[s.index]); if (!now) return;
    if (s.loaded && s.loaded.id === now.id && now.clipId && sig(now) !== s.loaded.sig && !s.busy) load(s.index, { autoplay: s.want });
    else applyVol(now);
  }

  // Keyboard: Space = play/pause, →/← = next/previous — only when nothing else could want the key:
  // not in a field, on a button or link (Space presses it), in a list that uses the arrows, inside a
  // dialog or menu, with a modifier held (Alt+← is the browser's Back), or as a key repeat.
  function onKey(e) {
    if (s.index < 0 || e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.target?.closest?.('input, textarea, select, button, a[href], summary, [contenteditable], [tabindex], [role=dialog], [role=menu]') || document.querySelector('.backdrop')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePause(); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); next(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); prev(); }
  }
  function mount() {
    if (!audio) return () => {};
    audio.ontimeupdate = () => set.time({ cur: audio.currentTime || 0, dur: audio.duration || 0 });
    audio.onloadedmetadata = () => set.time({ cur: audio.currentTime || 0, dur: audio.duration || 0 });
    audio.onended = () => { if (s.repeat === 'one') load(s.index); else next(true); };
    // paused or resumed from outside the app (a media key, headphones unplugged): show it
    audio.onpause = () => { if (!s.busy && !audio.ended && s.want) setWant(false); };
    audio.onplay = () => { if (!s.busy && !s.want) setWant(true); };
    window.addEventListener('keydown', onKey);
    getSetting('playerVolume', 1).then((v) => { s.vol = Math.max(0, Math.min(1, +v || 0)); set.volume(s.vol); applyVol(live(s.queue[s.index])); }).catch(() => {});
    return () => { audio.pause(); audio.ontimeupdate = audio.onloadedmetadata = audio.onended = audio.onpause = audio.onplay = null; window.removeEventListener('keydown', onKey); if (s.url) { URL.revokeObjectURL(s.url); s.url = null; } };
  }
  return {
    mount,
    api: {
      playQueue, play, togglePause, stop, next: () => next(false), prev, seek, toggleShuffle, cycleRepeat, setVolume,
      enqueue, removeAt, moveItem, clearUpcoming, sync, playIndex: (i) => load(i),
      playPause: (on) => { if (on !== s.want) togglePause(); },
      setLookup: (fn) => { s.lookup = fn; },
    },
  };
}

export function PlayerProvider({ children }) {
  const [queue, setQueue] = useState([]);
  const [index, setIndex] = useState(-1);
  const [playing, setPlaying] = useState(null);
  const [paused, setPaused] = useState(false);
  const [time, setTime] = useState({ cur: 0, dur: 0 });
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState('off');
  const [volume, setVolume] = useState(1);
  const ref = useRef(null);
  if (!ref.current) ref.current = makePlayer({ queue: setQueue, index: setIndex, playing: setPlaying, paused: setPaused, time: setTime, shuffle: setShuffle, repeat: setRepeat, volume: setVolume });
  useEffect(() => ref.current.mount(), []);
  const value = useMemo(() => ({ queue, index, playing, paused, shuffle, repeat, volume, ...ref.current.api }), [queue, index, playing, paused, shuffle, repeat, volume]);
  return createElement(Ctx.Provider, { value }, createElement(TimeCtx.Provider, { value: time }, children));
}
