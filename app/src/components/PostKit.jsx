import { useEffect, useMemo, useRef, useState } from 'react';
import Dialog from './Dialog.jsx';
import { getClip } from '../state/db.js';
import { decodeBlob, bufferToStereo, applyEdits, sanitizeFilename } from '../audio/wav.js';
import { writeToDir, download, ensureWritable } from '../backup/fs.js';
import { SHAPES, CANVAS_LOOP, GIF, stanzas, timedLines, envelope, draw } from '../post/kit.js';
import { t } from '../i18n.js';

const RATE = 44100, HZ = 50;
// i18n-keys: Tall 9:16 | Square 1:1 | Wide 16:9
const SHAPE_LABEL = { tall: 'Tall 9:16', square: 'Square 1:1', wide: 'Wide 16:9' };
const LENGTHS = [15, 30, 60, 0];
const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// The post kit: pictures and short videos for one finished song, built on this device from what the
// album already holds (cover, title, lyrics, the audio). Nothing is sent anywhere and no vendor is
// called; files go to the album's post/ folder, or to the browser's downloads.
export default function PostKit({ project, trackId, backupDir, backupName, albumDir, onClose }) {
  const songs = (project.tracks || []).filter((tk) => tk.clipId);
  const [id, setId] = useState(songs.some((tk) => tk.id === trackId) ? trackId : songs[0]?.id);
  const tk = songs.find((x) => x.id === id);
  const [shape, setShape] = useState('tall');
  const [len, setLen] = useState(30);
  const [from, setFrom] = useState(0);
  const [want, setWant] = useState(() => new Set(['cover', 'audiogram']));
  const [img, setImg] = useState(null);
  const [sound, setSound] = useState(null); // { id, channels, env, dur }
  const [busy, setBusy] = useState('');
  const [made, setMade] = useState([]);
  const [err, setErr] = useState('');
  const preview = useRef(null), abort = useRef(null);

  useEffect(() => { // the cover, once
    let live = true;
    if (project.cover?.id) getClip(project.cover.id).then((b) => b && createImageBitmap(b)).then((bm) => { if (live && bm) setImg(bm); }).catch(() => {}); // a cover the browser cannot draw: the kit goes on without it
    return () => { live = false; };
  }, [project.cover?.id]);

  useEffect(() => { // the song's sound, as it will be heard (trim, fades and volume applied)
    let live = true; setSound(null); setErr('');
    if (!tk) return undefined;
    (async () => {
      try {
        const channels = applyEdits(bufferToStereo(await decodeBlob(await getClip(tk.clipId))), RATE, { trimStartMs: tk.trimStartMs || 0, trimEndMs: tk.trimEndMs || 0, fadeInMs: tk.fadeInMs || 0, fadeOutMs: tk.fadeOutMs || 0, gain: tk.gain ?? 1 });
        if (live) setSound({ id: tk.id, channels, env: envelope(channels, RATE, HZ), dur: channels[0].length / RATE });
      } catch { if (live) setErr(t('This song\'s audio could not be read.')); }
    })();
    return () => { live = false; };
  }, [tk?.id, tk?.clipId]); // eslint-disable-line react-hooks/exhaustive-deps

  const timed = useMemo(() => {
    if (!tk) return { lines: [], exact: true };
    const x = timedLines({ words: tk.words, lrc: tk.lrc, lyrics: tk.instrumental ? '' : tk.lyrics, durSec: sound?.dur || (tk.durationMs || 0) / 1000 });
    const cut = (tk.trimStartMs || 0) / 1000; // the times were measured before the trim
    return cut && x.exact ? { ...x, lines: x.lines.map((l) => ({ ...l, t: l.t - cut, words: l.words?.map((w) => ({ ...w, t: w.t - cut })) })) } : x;
  }, [tk, sound?.dur]);
  const cards = useMemo(() => stanzas(tk?.instrumental ? '' : (tk?.lyrics || timed.lines.map((l) => l.text).join('\n'))), [tk, timed]);
  const hasWords = timed.lines.length > 0;

  const dur = sound?.dur || 0;
  const start = Math.max(0, Math.min(+from || 0, Math.max(0, dur - 1)));
  const sec = Math.max(1, len ? Math.min(len, dur - start) : dur - start);
  const scene = (kind, more = {}) => ({
    kind, img, title: tk?.title || t('Untitled'), artist: project.artist || '', font: getComputedStyle(document.body).fontFamily || 'sans-serif',
    colors: { bg: css('--bg', '#14161a'), accent: css('--accent', '#6ea8fe') }, timed, env: sound?.env, envHz: HZ, from: start, sec, ...more,
  });

  // What can be made, in the order it is made. `off` says why one cannot.
  const items = [
    { k: 'cover', label: t('Cover in all three shapes'), hint: t('3 pictures') },
    { k: 'cards', label: t('Lyric cards'), hint: t.n('{n} picture', '{n} pictures', cards.length), off: !cards.length && t('This song has no lyrics') },
    { k: 'audiogram', label: t('Audiogram'), hint: t('video with sound') },
    { k: 'lyrics', label: t('Lyric video'), hint: timed.byWord ? t('word by word') : timed.exact ? t('line by line') : t('line by line, timing guessed'), off: !hasWords && t('This song has no lyrics') },
    { k: 'loop', label: t('Spotify Canvas loop'), hint: t('8 seconds, no sound'), off: !img && t('Needs an album cover') },
    { k: 'gif', label: t('GIF'), hint: t('4 seconds, small') },
  ];
  const picked = items.filter((it) => want.has(it.k) && !it.off);
  const first = picked[0]?.k || 'cover';

  useEffect(() => { // a still of the first thing ticked
    const c = preview.current; if (!c || !tk) return;
    const [w, h] = first === 'loop' ? [CANVAS_LOOP.w, CANVAS_LOOP.h] : first === 'gif' ? [GIF.w, GIF.h] : SHAPES[shape];
    c.width = w / 3; c.height = h / 3;
    const ctx = c.getContext('2d'); ctx.setTransform(1 / 3, 0, 0, 1 / 3, 0, 0);
    const at = first === 'lyrics' && timed.lines.length ? Math.max(0, (timed.lines.find((l) => l.t >= start)?.t ?? start) - start + 0.4) : 0;
    draw(ctx, w, h, scene(first === 'cards' ? 'card' : first === 'gif' ? 'audiogram' : first, { card: cards[0] || [] }), at);
  }); // every render: cheap, and it follows the cover, theme and font as they load

  async function put(name, blob) {
    if (backupDir && await ensureWritable(backupDir)) await writeToDir(backupDir, `${albumDir || sanitizeFilename(project.title || 'Album')}/post/${name}`, blob);
    else download(blob, name);
  }

  async function run() {
    const ac = new AbortController(); abort.current = ac;
    const base = sanitizeFilename(tk.title || 'song'), files = [];
    const save = async (name, blob) => { await put(name, blob); files.push(name); setMade([...files]); };
    const step = (label) => (p) => setBusy(`${label} ${Math.round(p * 100)}%`);
    const part = () => { // the chosen part of the song, as its own piece of sound
      const a = Math.floor(start * RATE), n = Math.floor(sec * RATE), buf = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: RATE });
      sound.channels.forEach((ch, i) => buf.copyToChannel(ch.subarray(a, a + n), i));
      return buf;
    };
    const [W, H] = SHAPES[shape];
    setErr(''); setMade([]); setBusy(t('Starting…'));
    const release = typeof appFont !== 'undefined' && appFont.cloud?.hold ? appFont.cloud.hold('post kit') : null; // keeps the screen on and background sync out of the way
    try {
      const { png, gif, video } = await import('../post/encode.js');
      const still = async (name, w, h, s) => { const c = canvasOf(w, h); draw(c.getContext('2d'), w, h, s); await save(name, await png(c)); };
      for (const { k, label } of picked) {
        setBusy(label);
        if (k === 'cover') for (const [name, [w, h]] of Object.entries(SHAPES)) await still(`${base} - cover ${name}.png`, w, h, scene('cover'));
        if (k === 'cards') for (let i = 0; i < cards.length; i++) await still(`${base} - card ${String(i + 1).padStart(2, '0')} ${shape}.png`, W, H, scene('card', { card: cards[i] }));
        if (k === 'audiogram' || k === 'lyrics') {
          const s = scene(k), r = await video({ canvas: canvasOf(W, H), sec, frame: (ctx, at) => draw(ctx, W, H, s, at), audio: part(), onProgress: step(label), signal: ac.signal });
          await save(`${base} - ${k === 'lyrics' ? 'lyric video' : 'audiogram'} ${shape}.${r.ext}`, r.blob);
        }
        if (k === 'loop') {
          const { w, h, sec: ls } = CANVAS_LOOP, s = scene('loop', { sec: ls }), r = await video({ canvas: canvasOf(w, h), sec: ls, frame: (ctx, at) => draw(ctx, w, h, s, at), onProgress: step(label), signal: ac.signal });
          await save(`${base} - canvas.${r.ext}`, r.blob);
        }
        if (k === 'gif') {
          const s = scene('audiogram', { sec: GIF.sec }), r = await gif({ canvas: canvasOf(GIF.w, GIF.h), fps: GIF.fps, sec: Math.min(GIF.sec, sec), frame: (ctx, at) => draw(ctx, GIF.w, GIF.h, s, at), onProgress: step(label), signal: ac.signal });
          await save(`${base}.gif`, r.blob);
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') setErr(e.message === 'NOVIDEO' ? t('This browser cannot make video here. Pictures and the GIF still work; for video use a current Chrome, Edge or Safari.') : (e.message || String(e)));
    } finally { release?.(); setBusy(''); abort.current = null; }
  }
  const make = () => { const work = run(); try { if (typeof appFont !== 'undefined') appFont.busy(work, t('Making the post kit')); } catch { /* the bar is a nicety */ } };
  const close = () => { abort.current?.abort(); onClose(); };
  const toggle = (k) => setWant((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const webm = made.some((n) => n.endsWith('.webm'));

  return (
    <Dialog title={t('Post kit — “{album}”', { album: project.title || t('Album') })} onClose={close} width={720}
      footer={<>
        {busy ? <button onClick={() => abort.current?.abort()}>{t('Cancel')}</button> : <button onClick={close}>{t('Close')}</button>}
        <button className="primary" onClick={make} disabled={!tk || !sound || !picked.length || !!busy}>{busy || t('Make')}</button>
      </>}>
      {!songs.length ? <p className="note">{t('Nothing to post yet. Make or add a song first; the post kit turns it into pictures and short videos.')}</p> : (
        <div className="postkit">
          <div className="grow">
            <label>{t('Song')}
              <select value={id} onChange={(e) => { setId(e.target.value); setFrom(0); setMade([]); }} disabled={!!busy}>
                {songs.map((x) => <option key={x.id} value={x.id}>{x.title || t('Untitled')}</option>)}
              </select>
            </label>
            <div className="pk-label">{t('Shape')}</div>
            <div className="seg" role="group" aria-label={t('Shape')}>
              {Object.keys(SHAPES).map((k) => <button key={k} className={shape === k ? 'primary' : ''} aria-pressed={shape === k} onClick={() => setShape(k)} disabled={!!busy}>{t(SHAPE_LABEL[k])}</button>)}
            </div>
            <div className="pk-label">{t('Make')}</div>
            {items.map((it) => (
              <label key={it.k} className="pk-item">
                <input type="checkbox" checked={want.has(it.k) && !it.off} disabled={!!it.off || !!busy} onChange={() => toggle(it.k)} />
                <span className="grow">{it.label}</span><span className="dim">{it.off || it.hint}</span>
              </label>
            ))}
            <div className="pk-label">{t('Part of the song, for the videos')}</div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div className="seg" role="group" aria-label={t('Length')}>
                {LENGTHS.map((n) => <button key={n} className={len === n ? 'primary' : ''} aria-pressed={len === n} onClick={() => setLen(n)} disabled={!!busy}>{n ? t('{n} s', { n }) : t('Whole song')}</button>)}
              </div>
              <label className="row" style={{ margin: 0 }}>{t('from second')}
                <input type="number" inputMode="numeric" min="0" max={Math.max(0, Math.floor(dur - 1))} step="1" value={from} onChange={(e) => setFrom(e.target.value)} disabled={!!busy} style={{ width: 80 }} />
              </label>
            </div>
            <p className="note">{backupDir ? t('Files go to {folder}. The song itself is never changed.', { folder: `${backupName}/${albumDir || sanitizeFilename(project.title || 'Album')}/post/` }) : t('Files go to your downloads. The song itself is never changed.')}{' '}{t('Everything is made on this device; nothing is sent anywhere.')}</p>
          </div>
          <div className="pk-side">
            <canvas ref={preview} className="pk-preview" role="img" aria-label={t('Preview')} />
            {!sound && !err && <p className="note">{t('Reading the song…')}</p>}
          </div>
        </div>
      )}
      {err && <p className="note" style={{ color: 'var(--bad)' }}>{err}</p>}
      {made.length > 0 && <div className="note" style={{ color: 'var(--good)' }} data-clamp="6">✓ {t.n('{n} file made:', '{n} files made:', made.length)} {made.join(', ')}</div>}
      {webm && <p className="note">{t('This browser made WebM video, which some platforms (Spotify Canvas, Instagram) refuse. Chrome or Edge on a computer, or Safari, make MP4.')}</p>}
    </Dialog>
  );
}
