import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { safeUrl, normTitle } from '../album/library.js';
import { uid, putClip, getClip } from '../state/db.js';
import { TTS_MODELS, MUSIC_PROMPT_MAX, newTrackModel } from '../api/elevenlabs.js';
import { SFX_MODELS } from '../api/music.js';
import AttachmentStrip from './AttachmentStrip.jsx';
import MusicFields, { QC_COLOR, qcTitle } from './MusicFields.jsx';
import { Stars, NotesPanel, hasNotes } from './Rating.jsx';
import TypeBadge from './TypeBadge.jsx';
import NumInput from './NumInput.jsx';
import { albumRating } from '../album/taste.js';
import { pickFile } from '../backup/fs.js';
import { fmtDuration, fmtUsd, musicCost, ttsCost } from '../state/pricing.js';
import { THEMES } from '../state/themes.js';
import { isGap, trackKey, duplicateIds } from '../album/skeleton.js';
import { moveItems } from '../album/tree.js';
import { usePlayer, usePlayerTime } from './usePlayer.js';
import Waveform from './Waveform.jsx';
import { openMenu } from '../ui.jsx';
import { t } from '../i18n.js';

let dragIds = null; // track ids being dragged to a new place
let focusSeq = 0;

const canGenerate = (tk) => !(tk.status === 'gen' || tk.status === 'queued' || (tk.type === 'sfx' ? !tk.text?.trim() : tk.type === 'music' ? (tk.usePlan && !tk.vendor ? !tk.plan?.chunks?.length : !tk.prompt?.trim() || tk.prompt.length > MUSIC_PROMPT_MAX) : tk.type === 'dialog' ? !(tk.text?.trim() && tk.voiceId) : true));
// One line that says what a collapsed track is.
const preview = (tk) => (tk.type === 'music' ? (tk.usePlan && tk.plan?.chunks?.length ? [t.n('{n} section', '{n} sections', tk.plan.chunks.length), ...(tk.plan.chunks[0].positive_styles || [])].join(' · ') : tk.prompt || '') : tk.type === 'upload' ? tk.fileName || '' : tk.text || '').replace(/\s+/g, ' ').slice(0, 200);
// Does the thing now playing belong to this track (itself, one of its takes, one of its stems)?
const ownsPlaying = (tk, id) => !!id && (tk.id === id || (tk.repId || 'cur_' + tk.id) === id || (tk.takes || []).some((k) => k.id === id) || (tk.stems || []).some((s) => s.clipId === id));

// The playing track's waveform follows the position; the others never re-render for it.
function LiveWave({ clipId, onSeek }) { const { cur, dur } = usePlayerTime(); return <Waveform clipId={clipId} progress={dur ? cur / dur : 0} onSeek={onSeek} />; }

// One track. Collapsed it is a single line (drag handle, tick box, number, kind, rating, title and a
// preview, status, play); opened it shows everything. Memoized: typing in one track re-renders that
// track only. `api` and `env` keep their identity between renders, and `api.x` is looked up when
// called, so a row that did not re-render still reaches the newest handler.
const TrackRow = memo(function TrackRow({ tk, i, n, open, selected, dup, drop, nowId, paused, focus, api, env }) {
  const [notes, setNotes] = useState(false);
  const [edit, setEdit] = useState(false);
  const [linking, setLinking] = useState(null); // null | { files: null (loading) | [{ name, used, match }] }
  const [flash, setFlash] = useState(false);
  const root = useRef(null), title = useRef(null);
  const { prefs, apiKey, voices, ttsModels, finetunes, backupReady } = env;
  const patch = (up) => api.patch(tk.id, up);
  const mine = nowId === tk.id, gap = isGap(tk);

  // Shown from elsewhere (just added, the player, the Library, "n failed"): bring it into view and mark it.
  useEffect(() => {
    if (!focus) return;
    root.current?.scrollIntoView({ block: 'center' });
    if (focus.edit) { title.current?.focus(); title.current?.select(); }
    setFlash(true); const tm = setTimeout(() => setFlash(false), 1600);
    return () => clearTimeout(tm);
  }, [focus]);

  // 📎 Link file: the album folder's audio, best title match first.
  async function startLink() {
    setLinking({ files: null });
    const key = normTitle(tk.title);
    const files = (await api.listAudio()).map((f) => { const nm = normTitle(f.name); return { ...f, match: !!key && (nm === key || (Math.min(nm.length, key.length) >= 3 && (nm.includes(key) || key.includes(nm)))) }; })
      .sort((a, b) => (b.match - a.match) || (a.used - b.used) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    setLinking((l) => (l ? { files } : l));
  }
  const doLink = (src) => { setLinking(null); api.link(tk.id, src); };
  const show = (what) => { api.setOpen(tk.id, true); what(true); };
  const menu = (at) => openMenu(at, [
    tk.clipId && { icon: '▶', label: mine && !paused ? t('Pause') : t('Play'), run: () => api.play(tk) },
    tk.clipId && { icon: '⏭', label: t('Play next'), run: () => api.queue(tk, true) },
    tk.clipId && { icon: '♫', label: t('Add to queue'), run: () => api.queue(tk, false) },
    tk.type !== 'upload' && { icon: tk.clipId ? '↻' : '✦', label: tk.clipId ? t('Regenerate') : t('Generate'), disabled: !canGenerate(tk) || !backupReady, run: () => api.generate(tk.id) },
    '-',
    { icon: '📝', label: t('Notes, likes and dislikes'), run: () => show(setNotes) },
    tk.clipId && { icon: '✎', label: t('Trim and fade'), run: () => show(setEdit) },
    { icon: '📎', label: tk.clipId ? t('Use another audio file…') : t('Use an audio file…'), run: () => { api.setOpen(tk.id, true); startLink(); } },
    '-',
    { icon: '⧉', label: t('Duplicate'), run: () => api.duplicate(tk) },
    { icon: '＋', label: t('Insert a song below'), run: () => api.insert('music', tk.id) },
    { icon: '⤒', label: t('Move to the top'), disabled: i === 0, run: () => api.moveTo(tk.id, true) },
    { icon: '⤓', label: t('Move to the bottom'), disabled: i === n - 1, run: () => api.moveTo(tk.id, false) },
    '-',
    { icon: '🗑', label: t('Delete'), hint: 'Del', danger: true, run: () => api.remove([tk.id]) },
  ]);
  function onKey(e) {
    if (e.target !== e.currentTarget) return; // only when the row itself has focus, never while typing in it
    const row = (el) => (el?.classList?.contains('trk') ? el : null);
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) api.nudge(tk.id, e.key === 'ArrowUp' ? -1 : 1);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') api.selectAll();
    else if (e.ctrlKey || e.metaKey || e.altKey) return;
    else if (e.key === 'ArrowDown') row(e.currentTarget.nextElementSibling)?.focus();
    else if (e.key === 'ArrowUp') row(e.currentTarget.previousElementSibling)?.focus();
    else if (e.key === 'Enter') api.setOpen(tk.id, !open);
    else if (e.key === ' ') { if (tk.clipId) api.play(tk); }
    else if (e.key === 'Delete') api.remove(selected ? null : [tk.id]);
    else if (e.key === 'Escape') api.clearSel();
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) menu(e.currentTarget.querySelector('.trk-more'));
    else return;
    e.preventDefault();
  }
  const text = !open ? preview(tk) : '';
  const tab = open ? 0 : -1; // a collapsed row keeps Tab short: the row, its tick box, play and ⋯

  return (
    <div ref={root} tabIndex={0} data-track={tk.id} className={`trk${open ? ' open' : ''}${mine ? ' playing' : ''}${selected ? ' sel' : ''}${drop ? ' drop-' + drop : ''}${flash ? ' flash' : ''}`}
      onKeyDown={onKey} onDragOver={(e) => api.dragOver(e, tk.id)} onDrop={(e) => api.dragDrop(e)}
      onContextMenu={(e) => { if (e.target.closest('input, textarea, select, a')) return; e.preventDefault(); menu({ x: e.clientX, y: e.clientY }); }}>
      {/* Click a collapsed row to open it; an open one closes with its ▾ (so a stray click never hides what you are typing). */}
      <div className="trk-head" onClick={(e) => { if (!open && !e.target.closest('button, input, select, a, .stars, .grip')) api.setOpen(tk.id, true); }}>
        <span className="grip" draggable title={t('Drag to reorder')} aria-hidden="true" onDragStart={(e) => api.dragStart(e, tk.id, root.current)} onDragEnd={() => api.dragEnd()}>⠿</span>
        <input type="checkbox" checked={selected} onClick={(e) => api.select(tk.id, e.shiftKey)} onChange={() => {}} title={t('Select track')} aria-label={t('Select track')} />
        <span className="trk-n">{i + 1}</span>
        <TypeBadge type={tk.type} />
        <Stars value={tk.rating || 0} onChange={(v) => patch({ rating: v })} size={12} tabIndex={tab} />
        <button className="fav" tabIndex={tab} onClick={() => patch({ fav: !tk.fav })} title={tk.fav ? t('Unfavorite') : t('Favorite')} aria-pressed={!!tk.fav} style={{ color: tk.fav ? 'var(--gold, #f5c451)' : 'var(--dim)' }}>{tk.fav ? '★' : '☆'}</button>
        {open
          ? <input ref={title} className="grow trk-title" value={tk.title} onChange={(e) => patch({ title: e.target.value })} aria-label={t('Track title')} placeholder={t('Track title')} />
          : <span className="grow trk-title ell"><b>{tk.title || t('Untitled')}</b>{text && <span className="dim"> — {text}</span>}</span>}
        {tk.qc && <span className="badge" style={{ color: QC_COLOR[tk.qc.grade], borderColor: QC_COLOR[tk.qc.grade] }} title={qcTitle(tk.qc)}>{t('QC {grade}', { grade: tk.qc.grade })}{tk.qc.flags?.length ? ' ⚠' : ''}</span>}
        {(tk.takes?.length || 0) > 0 && <span className="badge" title={t('Other takes of this track (open ▸ Takes below)')}>{t('{n} takes', { n: tk.takes.length + 1 })}</span>}
        {dup && <span className="badge" style={{ color: 'var(--warn)', borderColor: 'var(--warn)' }} title={t('Same content as an earlier track — bulk-generate reuses its audio instead of paying again')}>{t('⚠ dup')}</span>}
        {tk.status === 'gen' ? <span className="status">{t('… generating')}</span> : tk.status === 'queued' ? <span className="status">{t('⏳ queued')}</span>
          : tk.status === 'error' ? <span className="status err ell" title={tk.error}>⚠ {tk.error}</span> : gap ? <span className="badge" style={{ color: 'var(--warn)', borderColor: 'var(--warn)' }}>{t('gap')}</span> : null}
        {tk.clipId && <span className="dim trk-dur">{fmtDuration(tk.durationMs)}</span>}
        {tk.clipId
          ? <button className="mini" onClick={() => api.play(tk)} aria-label={mine && !paused ? t('Pause') : t('Play')} title={mine && !paused ? t('Pause') : t('Play')}>{mine && !paused ? '⏸' : '▶'}</button>
          : gap && <button className="mini" onClick={() => api.generate(tk.id)} disabled={!canGenerate(tk) || !backupReady} title={t('Generate')} aria-label={t('Generate')}>✦</button>}
        <button className="mini trk-more" onClick={(e) => menu(e.currentTarget)} title={t('More actions')} aria-label={t('More actions')} aria-haspopup="menu">⋯</button>
        <button className="twisty" tabIndex={-1} onClick={() => api.setOpen(tk.id, !open)} aria-expanded={open} aria-label={open ? t('Collapse') : t('Expand')} title={open ? t('Collapse') : t('Expand')}>{open ? '▾' : '▸'}</button>
      </div>

      {open && (
        <div className="trk-body">
          {notes && <NotesPanel obj={tk} onChange={patch} />}
          {tk.clipId && (mine
            ? <LiveWave clipId={tk.clipId} onSeek={(f) => api.play(tk, f)} />
            : <Waveform clipId={tk.clipId} onSeek={(f) => api.play(tk, f)} />)}

          {tk.type === 'music' && <MusicFields t={tk} patch={patch} prefs={prefs} apiKey={apiKey} player={{ play: (k, list) => api.playTake(k, list), playing: nowId, paused }} finetunes={finetunes} onDeleteTakes={(a, b) => api.deleteTakes(a, b)} onInpaint={(a, b) => api.inpaint(a, b)} />}
          {tk.type === 'dialog' && (
            <>
              <label>{t('Text')}</label>
              <textarea value={tk.text} onChange={(e) => patch({ text: e.target.value })} placeholder={t('Spoken line to splice into the album…')} />
              <div className="row" style={{ marginTop: 6 }}>
                <div className="grow"><label>{t('Voice')}</label><select value={tk.voiceId} onChange={(e) => patch({ voiceId: e.target.value, voiceName: voices.find((v) => v.id === e.target.value)?.name || '' })}>
                  <option value="">{voices.length ? t('— pick a voice —') : t('— test key in Settings to load voices —')}</option>
                  {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select></div>
                <div className="grow"><label>{t('Model')}</label><select value={tk.ttsModel} onChange={(e) => patch({ ttsModel: e.target.value })}>{ttsModels.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
              </div>
            </>
          )}
          {tk.type === 'sfx' && (
            <>
              <label>{t('Sound to make')}</label>
              <textarea value={tk.text || ''} onChange={(e) => patch({ text: e.target.value })} placeholder={t('e.g. heavy door slams shut in a stone hall, long echo')} />
              <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                <div><label>{t('Length (s, 0 = auto)')}</label><NumInput min={0} max={30} step="0.5" value={tk.sfxDuration || 0} onChange={(v) => patch({ sfxDuration: v })} style={{ width: 90 }} /></div>
                <div><label>{t('Follow prompt')}</label><input type="range" min="0" max="1" step="0.05" value={tk.promptInfluence ?? 0.3} onChange={(e) => patch({ promptInfluence: +e.target.value })} style={{ width: 110 }} /></div>
                <div className="grow"><label>{t('Model')}</label><select value={tk.sfxModel || SFX_MODELS[0].id} onChange={(e) => patch({ sfxModel: e.target.value })}>{SFX_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></div>
                <label style={{ marginTop: 20 }}><input type="checkbox" checked={!!tk.loop} onChange={(e) => patch({ loop: e.target.checked })} style={{ width: 'auto', marginInlineEnd: 5 }} />{t('Loop seamlessly')}</label>
              </div>
            </>
          )}
          {tk.type === 'upload' && (
            <p className="note">{t('Uploaded file: {fileName}', { fileName: tk.fileName })}{' '}<button className="mini" title={t('Turn this upload into a song entry: keep the audio, add the prompt it was made from')}
                onClick={() => patch({ type: 'music', prompt: '', lengthMs: Math.max(3000, Math.min(600000, Math.round((tk.durationMs || 60000) / 1000) * 1000)), ...newTrackModel(prefs), instrumental: false })}>{t('＋ Add prompt (make it a song)')}</button>
            </p>
          )}

          <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
            {tk.type !== 'upload' && (
              <button className={tk.clipId ? 'mini' : 'mini primary'} onClick={() => api.generate(tk.id)} disabled={!canGenerate(tk)}>
                {tk.status === 'gen' ? t('… generating') : tk.status === 'queued' ? t('⏳ queued') : tk.clipId ? t('↻ Regenerate') : t('✦ Generate')}
              </button>
            )}
            {tk.clipId && tk.type !== 'dialog' && <select className="mini" value="" onChange={(e) => { if (e.target.value) api.stems(tk, e.target.value); }} style={{ width: 'auto' }} title={t('Split into stems (vocals, drums, bass…) — written to the album\'s stems/ folder')}><option value="">{t('🎚 Stems…')}</option><option value="six_stems_v1">{t('6 stems')}</option><option value="two_stems_v1">{t('2 stems (vocals / music)')}</option></select>}
            <button className="mini" onClick={() => (linking ? setLinking(null) : startLink())} title={t('Use an audio file that already exists — from this album\'s folder or your computer. No regeneration, no spend.')}>📎 {tk.clipId ? t('Relink') : t('Link file')}</button>
            {tk.clipId && <button className={`mini${edit ? ' primary' : ''}`} onClick={() => setEdit((v) => !v)} aria-pressed={edit}>{t('✎ Trim / fade')}</button>}
            <button className={`mini${notes || hasNotes(tk) ? ' primary' : ''}`} onClick={() => setNotes((v) => !v)} aria-pressed={notes} title={t('Notes, likes and dislikes for this song')}>{t('📝 Notes')}</button>
            <span className={`status ${tk.status === 'error' ? 'err' : ''}`}>
              {tk.status === 'gen' ? t('Calling ElevenLabs…') : tk.status === 'queued' ? t('Waiting in the generation queue') : tk.status === 'error' ? '⚠ ' + tk.error : tk.clipId ? t('✓ ready') : ''}
            </span>
            <div className="grow" />
            <input value={tk.sourceUrl || ''} onChange={(e) => patch({ sourceUrl: e.target.value.trim() })} placeholder={t('🔗 song page URL (e.g. ElevenLabs)')} title={t('The web page this song was generated on')} style={{ width: 230, fontSize: 12, padding: '3px 7px' }} />
            {safeUrl(tk.sourceUrl) && <a href={safeUrl(tk.sourceUrl)} target="_blank" rel="noopener noreferrer" title={t('Open the page this song was generated on')}>↗</a>}
            {tk.clipId && <span className="gain" title={t('Above 100% makes exports louder; playback here tops out at 100%')}>{t('vol')}{' '}<input type="range" min="0" max="1.5" step="0.05" value={tk.gain ?? 1} onChange={(e) => patch({ gain: +e.target.value })} aria-label={t('Track volume')} />{Math.round((tk.gain ?? 1) * 100)}%</span>}
          </div>

          {tk.stems?.length > 0 && (
            <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 4, fontSize: 12 }}>
              <span className="dim">{t('🎚 Stems:')}</span>
              {tk.stems.map((st) => <button key={st.clipId} className="mini" onClick={() => api.playStem(tk, st)} title={st.file}>{nowId === st.clipId && !paused ? '⏸' : '▶'} {st.name}</button>)}
            </div>
          )}
          {linking && (
            <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
              {backupReady && (
                <select value="" onChange={(e) => e.target.value && doLink(e.target.value)} className="grow" style={{ minWidth: 220 }}>
                  <option value="">{linking.files === null ? t('Reading the album folder…') : linking.files.length ? t('Pick a file in this album\'s folder ({count})…', { count: linking.files.length }) : t('No audio files in this album’s folder')}</option>
                  {(linking.files || []).map((f) => <option key={f.name} value={f.name}>{f.match ? '★ ' : ''}{f.used ? t('(in use) ') : ''}{f.name}</option>)}
                </select>
              )}
              <button className="mini" onClick={() => pickFile('audio/*').then((fs) => fs[0] && doLink(fs[0]))}>{t('From computer…')}</button>
              <button className="mini" onClick={() => setLinking(null)}>{t('Cancel')}</button>
              <span className="dim" style={{ fontSize: 11 }}>{t('★ = name matches this track')}</span>
            </div>
          )}

          {tk.clipId && edit && (
            <div className="row" style={{ marginTop: 8, gap: 12, flexWrap: 'wrap', fontSize: 11, color: 'var(--dim)' }}>
              {[['trimStartMs', t('trim in')], ['trimEndMs', t('trim out')], ['fadeInMs', t('fade in')], ['fadeOutMs', t('fade out')]].map(([k, lbl]) => (
                <label key={k} className="row" style={{ margin: 0, gap: 4 }}>{lbl} <NumInput min={0} max={600} step="0.1" value={Math.round((tk[k] || 0) / 100) / 10} onChange={(v) => patch({ [k]: Math.round(v * 1000) })} style={{ width: 64 }} /> {t('s')}</label>
              ))}
              <span>{t('· applied on export & album mix')}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

// The album builder: curate prompts, generate music, splice dialog / uploads, reorder, edit
// (trim/fade/volume), and preview. `updateProject((prev)=>next)` persists. App gives each album its
// own Editor (keyed by id), so nothing here — selection, open rows — leaks from one album to the next.
export default function Editor({ project, apiKey, prefs, voices, ttsModels = TTS_MODELS, backupReady, group, onTheme, coverUrl, updateProject, updateAlbum, backupClip, writeSkeleton, onSetCover, onClearCover, onDuplicateAlbum, onCopyPath, onExport, onPostKit, onMetadata, onAttachments, onLoadSkeleton, onScanFolder, onListAlbumAudio, onLinkFile, onGenerate, onUpload, onDeleteTakes, onInpaint, onFromSong, onFromVideo, onStems, finetunes = [], queued = 0, playlists, onAddToPlaylist, onPublish, publishName,
  onRename, onRemoveTracks, focusTitle = false, focusTrack = null, allOpen = false, onAllOpen }) {
  const tracks = project.tracks || [];
  const player = usePlayer();
  const [open, setOpen] = useState(() => new Set(allOpen ? tracks.map((tk) => tk.id) : []));
  const [sel, setSel] = useState(() => new Set());
  const [drop, setDrop] = useState(null);    // { id, after } — where a dragged track would land
  const [focus, setFocus] = useState(null);  // { id, n, edit } — a track to bring into view
  const [titleDraft, setTitleDraft] = useState(null); // the album title while it is being typed
  const [notes, setNotes] = useState(false);
  const anchor = useRef(null), seen = useRef(new Set(tracks.map((tk) => tk.id))), titleEl = useRef(null), draft = useRef(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ar = albumRating(project);
  const staticPlaylists = (playlists || []).filter((p) => p.kind === 'static');

  const setTracks = (fn) => updateProject((p) => ({ ...p, tracks: fn(p.tracks || []) }));
  const setMeta = (k, v) => updateProject((p) => ({ ...p, [k]: v }));
  const picked = tracks.filter((tk) => sel.has(tk.id)); // what is ticked AND still in this album

  // With "expand all" on, tracks that arrive later (uploads, an agent's album.json) open too.
  useEffect(() => {
    const fresh = tracks.filter((tk) => !seen.current.has(tk.id)).map((tk) => tk.id);
    for (const id of fresh) seen.current.add(id);
    if (allOpen && fresh.length) setOpen((s) => new Set([...s, ...fresh]));
  }, [tracks, allOpen]);
  useEffect(() => { if (focusTitle) { titleEl.current?.focus(); titleEl.current?.select(); } }, [focusTitle]);
  // "Show this song in its album" from the player bar or the Library.
  useEffect(() => { if (focusTrack?.id) { setOpen((s) => new Set(s).add(focusTrack.id)); setFocus({ id: focusTrack.id, n: ++focusSeq }); } }, [focusTrack]);
  // The title names the album's folder, so it is applied when you leave the field — also when the
  // field goes away under you (Back, another album opened from the keyboard).
  draft.current = titleDraft;
  const commitTitle = (v) => { if (v != null && v.trim() && v.trim() !== project.title) onRename(v); };
  useEffect(() => () => commitTitle(draft.current), []); // eslint-disable-line react-hooks/exhaustive-deps

  function addTrack(type, afterId = null) {
    const id = uid('t_'), v = voices.find((x) => x.id === prefs.defaultVoiceId);
    const make = (n) => (type === 'dialog' ? { id, type, title: 'Dialog', text: '', voiceId: prefs.defaultVoiceId || '', voiceName: v?.name || '', ttsModel: prefs.ttsModel, status: 'idle', gain: 1 }
      : type === 'sfx' ? { id, type, title: 'Sound effect', text: '', sfxDuration: 0, loop: false, promptInfluence: 0.3, sfxModel: SFX_MODELS[0].id, status: 'idle', gain: 1 }
      : { id, type: 'music', title: `Track ${n}`, prompt: '', lengthMs: (prefs.defaultLengthSec || 60) * 1000, ...newTrackModel(prefs), instrumental: false, status: 'idle', gain: 1 });
    setTracks((ts) => { const at = afterId ? ts.findIndex((x) => x.id === afterId) + 1 : 0; const c = [...ts]; c.splice(at || ts.length, 0, make(ts.length + 1)); return c; });
    seen.current.add(id);
    setOpen((s) => new Set(s).add(id)); setFocus({ id, n: ++focusSeq, edit: true }); // open, in view, title ready to type
  }
  async function addUploads() { const files = await pickFile('audio/*'); if (files.length) onUpload(files); }
  // A copy is its own track: its own audio clip and file, and none of the original's other takes or stems.
  async function duplicateTrack(tk) {
    const pid = project.id; // pinned: copying the audio takes a moment, and you may open another album meanwhile
    const nt = { ...tk, id: uid('t_'), title: t('{title} (copy)', { title: tk.title || t('Track') }), backupFile: null, importFile: undefined, takes: [], stems: undefined, repId: undefined, takeNote: '', status: tk.clipId ? 'ready' : 'idle', error: '' };
    if (tk.clipId) {
      const b = await getClip(tk.clipId);
      if (b) { nt.clipId = uid('clip_'); await putClip(nt.clipId, b); nt.backupFile = await backupClip(nt, b, pid); } else { nt.clipId = null; nt.status = 'idle'; }
    }
    seen.current.add(nt.id);
    await updateAlbum(pid, (p) => { const ts = p.tracks || [], i = ts.findIndex((x) => x.id === tk.id), c = [...ts]; c.splice(i < 0 ? c.length : i + 1, 0, nt); return { ...p, tracks: c }; });
    if (alive.current) setFocus({ id: nt.id, n: ++focusSeq });
  }
  const stemTrack = (tk, st) => ({ ...st, id: st.clipId, title: `${tk.title} · ${st.name}`, gain: 1 });
  const selectAll = () => setSel(new Set(tracks.map((tk) => tk.id)));

  // Everything a track row may call, on one object whose identity never changes.
  const api = useRef({}).current;
  Object.assign(api, {
    patch: (id, up) => setTracks((ts) => ts.map((tk) => (tk.id === id ? { ...tk, ...up } : tk))),
    setOpen: (id, v) => setOpen((s) => { const n = new Set(s); v ? n.add(id) : n.delete(id); return n; }),
    select(id, shift) { // a click toggles; Shift+click takes the whole range from the last click
      const from = anchor.current; // read now: the updater below runs later, after the anchor has moved on
      setSel((s) => {
        const n = new Set(s), a = tracks.findIndex((x) => x.id === from), b = tracks.findIndex((x) => x.id === id);
        if (shift && a >= 0 && b >= 0 && a !== b) for (let j = Math.min(a, b); j <= Math.max(a, b); j++) n.add(tracks[j].id);
        else n.has(id) ? n.delete(id) : n.add(id);
        return n;
      });
      anchor.current = id;
    },
    selectAll, clearSel: () => setSel(new Set()),
    remove(ids) {
      const list = ids || picked.map((tk) => tk.id); if (!list.length) return;
      // The keyboard stays in the list: if focus was on a row being deleted, it moves to the next one left.
      const gone = new Set(list), had = document.activeElement?.closest?.('.trk')?.dataset.track, at = tracks.findIndex((tk) => tk.id === had);
      const next = had && gone.has(had) ? tracks.slice(at + 1).find((tk) => !gone.has(tk.id)) || tracks.slice(0, at).reverse().find((tk) => !gone.has(tk.id)) : null;
      onRemoveTracks(list); setSel(new Set());
      if (next) requestAnimationFrame(() => document.querySelector(`.ed .trk[data-track="${CSS.escape(next.id)}"]`)?.focus());
    },
    duplicate: duplicateTrack, insert: addTrack,
    moveTo: (id, top) => setTracks((ts) => moveItems(ts, [id], top ? ts[0]?.id : null)),
    nudge: (id, d) => setTracks((ts) => { const a = ts.findIndex((x) => x.id === id), b = a + d; if (a < 0 || b < 0 || b >= ts.length) return ts; const c = [...ts]; [c[a], c[b]] = [c[b], c[a]]; return c; }),
    play: (tk, frac = 0) => player.play(tk, tracks, { frac }),
    playTake: (k, list) => player.play(k, list),
    playStem: (tk, st) => player.play(stemTrack(tk, st), tk.stems.map((x) => stemTrack(tk, x))),
    queue: (tk, next) => player.enqueue([tk], { next }),
    generate: (id) => onGenerate([id]), stems: onStems, link: onLinkFile, listAudio: onListAlbumAudio, deleteTakes: onDeleteTakes, inpaint: onInpaint,
    dragStart(e, id, rowEl) {
      dragIds = sel.has(id) ? picked.map((tk) => tk.id) : [id]; // dragging a ticked track takes all ticked tracks along
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '');
      try { if (rowEl) e.dataTransfer.setDragImage(rowEl, 16, 16); } catch { /* keeps the default image */ }
    },
    dragOver(e, id) {
      if (!dragIds) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      const r = e.currentTarget.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      setDrop((d) => (d && d.id === id && d.after === after ? d : { id, after }));
    },
    dragDrop(e) {
      if (!dragIds || !drop) return;
      e.preventDefault();
      const ids = dragIds, i = tracks.findIndex((x) => x.id === drop.id), before = drop.after ? tracks[i + 1]?.id ?? null : drop.id;
      dragIds = null; setDrop(null);
      setTracks((ts) => moveItems(ts, ids, before));
    },
    dragEnd() { dragIds = null; setDrop(null); },
  });
  const env = useMemo(() => ({ prefs, apiKey, voices, ttsModels, finetunes, backupReady }), [prefs, apiKey, voices, ttsModels, finetunes, backupReady]);

  const gaps = tracks.filter(isGap);
  const dups = duplicateIds(tracks);
  const failed = tracks.filter((tk) => tk.status === 'error');
  // Estimated cost of filling the gaps, accounting for duplicate-reuse (a gap matching existing/earlier audio is free).
  const gapCost = (() => {
    const had = new Set(tracks.filter((tk) => tk.clipId).map(trackKey).filter(Boolean));
    let c = 0;
    for (const tk of gaps) { const k = trackKey(tk); if (k && had.has(k)) continue; if (k) had.add(k); c += tk.type === 'music' ? musicCost(tk.lengthMs || 60000) : ttsCost((tk.text || '').trim().length); }
    return c;
  })();
  const totalMs = tracks.reduce((s, tk) => s + (tk.clipId ? tk.durationMs || 0 : 0), 0);
  const readyCount = tracks.filter((tk) => tk.clipId).length;
  const everyOpen = tracks.length > 0 && tracks.every((tk) => open.has(tk.id));
  const addMenu = (at) => openMenu(at, [
    { icon: '💬', label: t('Dialog line'), run: () => addTrack('dialog') },
    { icon: '🔔', label: t('Sound effect'), title: t('A sound-effect track (0.5–30 s) — transitions, interludes, ambience'), run: () => addTrack('sfx') },
    { icon: '⭱', label: t('Upload audio…'), run: addUploads },
    '-',
    { icon: '🎧', label: t('From a song…'), title: t('Reverse-engineer an existing song into a plan — recreate it, make siblings in its style'), run: onFromSong },
    { icon: '🎬', label: t('From video…'), title: t('Score one or more video clips'), run: onFromVideo },
  ]);

  return (
    <div className="ed">
      <div className="row" style={{ marginBottom: 8 }}>
        <button className="cover" title={t('Album cover — click to set')} onClick={() => pickFile('image/*').then((fs) => fs[0] && onSetCover(fs[0]))}>
          {coverUrl ? <img src={coverUrl} alt={t('cover')} /> : <span>＋<br />{t('cover')}</span>}
        </button>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row"><input ref={titleEl} className="grow" value={titleDraft ?? project.title} onChange={(e) => setTitleDraft(e.target.value)} onBlur={() => { const v = titleDraft; setTitleDraft(null); commitTitle(v); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape' && titleDraft != null) { e.stopPropagation(); setTitleDraft(null); } }}
            placeholder={t('Album title')} aria-label={t('Album title')} style={{ fontSize: 18, fontWeight: 600 }} /></div>
          <div className="row" style={{ marginTop: 4, flexWrap: 'wrap' }}>
            <input value={project.artist || ''} onChange={(e) => setMeta('artist', e.target.value)} placeholder={t('Artist')} aria-label={t('Artist')} style={{ maxWidth: 200 }} />
            <Stars value={project.rating || 0} onChange={(v) => setMeta('rating', v)} calc={ar.calc} n={ar.n} size={16} />
            <button className={`mini${notes || hasNotes(project) ? ' primary' : ''}`} onClick={() => setNotes((v) => !v)} aria-pressed={notes} title={t('Album notes, likes and dislikes')}>📝</button>
            <button className="mini" onClick={onDuplicateAlbum} title={t('Duplicate this album')}>{t('⧉ Duplicate')}</button>
            <button className="mini" onClick={onCopyPath} disabled={!backupReady} title={t('Open this album\'s folder in File Explorer (or copy its path)')}>{t('📂 Open folder')}</button>
            {coverUrl && <button className="mini" onClick={onClearCover}>{t('Remove cover')}</button>}
          </div>
        </div>
      </div>
      {group && (
        <div className="row" style={{ marginBottom: 8, fontSize: 12 }}>
          <span className="dim">📁 {group.name}</span>
          <span className="dim">{t('· 🎨 theme')}</span>
          <select value={group.theme || 'default'} onChange={(e) => onTheme(e.target.value)} style={{ width: 'auto' }} title={t('Visual theme for this album\'s group')}>
            {Object.entries(THEMES).map(([k, th]) => <option key={k} value={k}>{th.label}</option>)}
          </select>
        </div>
      )}
      <textarea className="autogrow" value={project.description || ''} onChange={(e) => setMeta('description', e.target.value)} placeholder={t('Album description / creative brief — the skeleton an external Claude Code session will build from…')} style={{ marginBottom: 8, minHeight: 40 }} />
      <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        <button onClick={onMetadata}>{t('🏷 Metadata…')}</button>
        <button onClick={onAttachments}>{t('📎 Attachments')}{project.attachments?.length ? ` (${project.attachments.length})` : ''}…</button>
        <button onClick={() => writeSkeleton()} disabled={!backupReady} title={t('Write album.json + AGENT.md to the backup folder')}>{t('⤓ Write skeleton')}</button>
        <button onClick={onLoadSkeleton} disabled={!backupReady} title={t('Re-import album.json edited by an agent')}>{t('⤒ Load skeleton')}</button>
        <button onClick={onScanFolder} disabled={!backupReady} title={t('Scan this album\'s folder — recover audio for gap tracks and import any loose audio files')}>{t('🔎 Scan folder')}</button>
      </div>

      {notes && <NotesPanel obj={project} what="album" onChange={(up) => updateProject((p) => ({ ...p, ...up }))} />}
      <AttachmentStrip list={project.attachments} />

      {!backupReady && <p className="note" style={{ color: 'var(--warn)' }}>{t('⚠ Set a backup folder outside the app (Settings) — required before generating, and where the album skeleton is exposed for an external agent.')}</p>}

      {/* Stays at the top of the pane while the track list scrolls under it. */}
      <div className="ed-bar">
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button onClick={() => addTrack('music')}>{t('＋ Song')}</button>
          <button onClick={(e) => addMenu(e.currentTarget)} aria-haspopup="menu" title={t('Add a dialog line, a sound effect, your own audio, or tracks from a song or a video')}>{t('＋ Other ▾')}</button>
          <button onClick={() => onGenerate(gaps.map((tk) => tk.id))} disabled={!gaps.some((tk) => tk.status !== 'queued' && tk.status !== 'gen') || !backupReady} title={t('Queue every track that has no audio yet — est. {usd}. Keeps running while you browse other albums.', { usd: fmtUsd(gapCost) })}>{queued ? t('⏳ {queued} queued for this album', { queued: queued }) : t('⚡ Generate all gaps{value}', { value: gaps.length ? ` (${gaps.length}, ~${fmtUsd(gapCost)})` : '' })}</button>
          <div className="grow" />
          <button onClick={() => player.playQueue(tracks.filter((tk) => tk.clipId))} disabled={!readyCount}>{t('▶ Play all')}</button>
          <button onClick={() => player.enqueue(tracks.filter((tk) => tk.clipId))} disabled={!readyCount} title={t('Add this album to the end of the play queue')}>{t('＋♫ Queue')}</button>
          <button onClick={onPublish} disabled={!readyCount} title={publishName ? t('Write tagged tracks + playlist to {publishName}/', { publishName: publishName }) : t('Set a publish folder in Settings (e.g. a phone-synced drive)')}>{t('⇪ Publish')}</button>
          <button onClick={onPostKit} disabled={!readyCount} title={t('Pictures and short videos for posting a song: cover sizes, lyric cards, audiogram, lyric video, Canvas loop, GIF')}>{t('📣 Post kit')}</button>
          <button className="primary" onClick={onExport} disabled={!readyCount}>{t('⤓ Export album')}</button>
        </div>
        <div className="row ed-status">
          <input type="checkbox" checked={tracks.length > 0 && picked.length === tracks.length} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && picked.length < tracks.length; }}
            onChange={(e) => (e.target.checked ? selectAll() : setSel(new Set()))} disabled={!tracks.length} title={t('Select all tracks')} aria-label={t('Select all tracks')} />
          {picked.length > 0 ? (
            <>
              <b>{t('{size} selected', { size: picked.length })}</b>
              <button className="mini" onClick={() => player.playQueue(picked.filter((tk) => tk.clipId))} disabled={!picked.some((tk) => tk.clipId)}>{t('▶ Play')}</button>
              <button className="mini" onClick={() => player.enqueue(picked.filter((tk) => tk.clipId))} disabled={!picked.some((tk) => tk.clipId)}>{t('＋♫ Queue')}</button>
              <button className="mini" onClick={() => onGenerate(picked.filter(isGap).map((tk) => tk.id))} disabled={!picked.some(isGap) || !backupReady}>{t('⚡ Generate gaps ({count})', { count: picked.filter(isGap).length })}</button>
              {staticPlaylists.length > 0 && (
                <select value="" onChange={(e) => { if (e.target.value) { onAddToPlaylist(picked.map((tk) => ({ projectId: project.id, trackId: tk.id })), e.target.value); setSel(new Set()); } }} style={{ width: 'auto' }} className="mini">
                  <option value="">{t('＋ Add to playlist…')}</option>
                  {staticPlaylists.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                </select>
              )}
              <button className="mini danger" onClick={() => api.remove(null)}>{t('🗑 Delete')}</button>
              <button className="mini" onClick={() => setSel(new Set())}>{t('Clear')}</button>
            </>
          ) : (
            <span className="dim">{t.n('{n} track', '{n} tracks', tracks.length)}{' '}{t.n('· {count} ready · {n} gap', '· {count} ready · {n} gaps', gaps.length, { count: readyCount })} · {fmtDuration(totalMs)}</span>
          )}
          <div className="grow" />
          {failed.length > 0 && <button className="mini danger" onClick={() => { setOpen((s) => new Set(s).add(failed[0].id)); setFocus({ id: failed[0].id, n: ++focusSeq }); }} title={t('Show the first track that failed to generate')}>{t.n('⚠ {n} failed', '⚠ {n} failed', failed.length)}</button>}
          {tracks.length > 0 && <button className="mini" onClick={() => { setOpen(everyOpen ? new Set() : new Set(tracks.map((tk) => tk.id))); onAllOpen?.(!everyOpen); }} title={t('Show every track in full, or one line each — remembered for next time')}>{everyOpen ? t('⊟ Collapse all') : t('⊞ Expand all')}</button>}
        </div>
      </div>
      {dups.size > 0 && <p className="note" style={{ color: 'var(--warn)' }}>{t.n('⚠ {n} duplicate track', '⚠ {n} duplicate tracks', dups.size)}{' '}{t('(same prompt/voice) — “Generate all gaps” reuses audio instead of paying twice.')}</p>}

      {!tracks.length && <div className="empty">{t('Add a song, dialog line, or upload to start building your album.')}</div>}

      <div className="trk-list" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrop(null); }}>
        {tracks.map((tk, i) => {
          const nowId = ownsPlaying(tk, player.playing) ? player.playing : null;
          return <TrackRow key={tk.id} tk={tk} i={i} n={tracks.length} open={open.has(tk.id)} selected={sel.has(tk.id)} dup={dups.has(tk.id)} api={api} env={env}
            drop={drop?.id === tk.id ? (drop.after ? 'after' : 'before') : ''} nowId={nowId} paused={nowId ? player.paused : false} focus={focus?.id === tk.id ? focus : null} />;
        })}
      </div>
    </div>
  );
}
