import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { usePlayer } from './usePlayer.js';
import { libraryRows, filterRows, sortRows, libraryStats, breakdown, toCsv, logbook } from '../album/library.js';
import { Stars } from './Rating.jsx';
import TypeBadge, { typeLabel } from './TypeBadge.jsx';
import { groupFolderPath } from '../album/skeleton.js';
import { fmtDuration, fmtUsd } from '../state/pricing.js';
import { download } from '../backup/fs.js';
import { t } from '../i18n.js';

const COLS = [
  { key: 'rating', label: t('Rating') }, { key: 'fav', label: '♥', name: t('Favorite') }, { key: 'title', label: t('Title') }, { key: 'album', label: t('Album') }, { key: 'group', label: t('Group') },
  { key: 'n', label: '#' }, { key: 'type', label: t('Type') }, { key: 'status', label: t('Status') }, { key: 'ms', label: t('Length') },
  { key: 'qc', label: t('QC') }, { key: 'takes', label: t('Takes') }, { key: 'genre', label: t('Genre') }, { key: 'year', label: t('Year') }, { key: 'url', label: '🔗', name: t('Link') }, { key: 'prompt', label: t('Prompt') }, { key: 'notes', label: t('Notes') },
];
const BREAKDOWNS = [
  { label: t('By group'), fn: (r) => r.group.split('/')[0] }, { label: t('By genre'), fn: (r) => r.genre },
  { label: t('By year'), fn: (r) => String(r.year || '') }, { label: t('By type'), fn: (r) => typeLabel(r.type) },
];
const STATUS = { ready: t('Ready'), gap: t('Gap'), empty: t('Empty') };
const BEST_FIRST = new Set(['rating', 'fav', 'ms', 'takes']); // a first click on these puts the most on top
const PAGE = 200; // ponytail: plain table shown a page at a time — virtualize if that ever feels slow
const NOF = { q: '', group: '', type: '', status: '', fav: false, minRating: 0 };
// What you were looking at survives a trip to an album and back (until the page is reloaded).
let kept = { f: NOF, sort: { key: 'album', dir: 1 }, showStats: true };

// Every track in the library as one sortable, filterable table, with stats that follow the filter.
export default function Library({ projects, groups, onOpenAlbum, onPatch, onGenerate, playlists = [], onAddToPlaylist }) {
  const player = usePlayer();
  const [f, setF] = useState(kept.f);
  const [sort, setSort] = useState(kept.sort);
  const [showStats, setShowStats] = useState(kept.showStats);
  const [sel, setSel] = useState(() => new Set()); const [anchor, setAnchor] = useState(-1);
  const [shown, setShown] = useState(PAGE);
  useEffect(() => { kept = { f, sort, showStats }; }, [f, sort, showStats]);
  // Typing in the filters is never held up by the table: the boxes update at once, the (memoized)
  // table and stats follow from this deferred copy as soon as there is a moment between keys.
  const fd = useDeferredValue(f);
  useEffect(() => { setShown(PAGE); setAnchor(-1); }, [fd, sort]);
  const all = useMemo(() => libraryRows(projects, groups), [projects, groups]);
  const rows = useMemo(() => sortRows(filterRows(all, fd), sort.key, sort.dir), [all, fd, sort]);
  const parts = useMemo(() => BREAKDOWNS.map(({ label, fn }) => ({ label, b: breakdown(rows, fn).slice(0, 8) })), [rows]);
  const s = useMemo(() => libraryStats(rows), [rows]);
  const groupOpts = useMemo(() => groups.map((g) => groupFolderPath(g, groups)).sort(), [groups]);
  const ready = useMemo(() => rows.filter((r) => r.status === 'ready').map((r) => r.track), [rows]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : k === 'minRating' ? +e.target.value : e.target.value }));
  const key = (r) => r.albumId + ':' + r.id;
  // Click toggles; Shift+click selects the range from the last click (Ctrl/⌘ just toggles, as usual).
  const pick = (i, e) => { const shift = e.shiftKey; setSel((cur) => { const n = new Set(cur); if (shift && anchor >= 0) { const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)]; for (let j = a; j <= b; j++) n.add(key(rows[j])); } else n.has(key(rows[i])) ? n.delete(key(rows[i])) : n.add(key(rows[i])); return n; }); setAnchor(i); };
  const chosen = sel.size ? rows.filter((r) => sel.has(key(r))) : [];
  const chosenReady = chosen.filter((r) => r.status === 'ready').map((r) => r.track), chosenGaps = chosen.filter((r) => r.status === 'gap');
  const byAlbum = (list) => { const m = new Map(); for (const r of list) { const a = m.get(r.albumId) || []; a.push(r.id); m.set(r.albumId, a); } return [...m].map(([projectId, trackIds]) => ({ projectId, trackIds })); };
  const by = (k) => setSort((x) => ({ key: k, dir: x.key === k ? -x.dir : BEST_FIRST.has(k) ? -1 : 1 }));
  const filtered = !!(f.q || f.group || f.type || f.status || f.fav || f.minRating);
  const statics = playlists.filter((p) => p.kind === 'static');
  const csv = () => download(new Blob(['﻿', toCsv(rows, ['album', 'group', 'n', 'title', 'type', 'status', 'ms', 'rating', 'fav', 'qc', 'takes', 'seed', 'genre', 'year', 'artist', 'url', 'prompt', 'notes'])], { type: 'text/csv;charset=utf-8' }), 'musicstudio-library.csv'); // the BOM lets a spreadsheet read accents and emoji
  // The rows are drawn again only when what they show changes — never just because a key was typed.
  const playingId = player.playing, isPaused = player.paused;
  const body = useMemo(() => (
    <tbody>
      {rows.slice(0, shown).map((r, i) => (
        <tr key={key(r)} className={`${playingId === r.id ? 'playing' : ''}${sel.has(key(r)) ? ' sel' : ''}`}>
          <td><input type="checkbox" style={{ width: 'auto' }} checked={sel.has(key(r))} onClick={(e) => pick(i, e)} onChange={() => {}} aria-label={t('Select “{title}”', { title: r.title || t('(untitled)') })} /></td>
          <td style={{ whiteSpace: 'nowrap' }}>{r.status === 'ready' && <button className="mini" onClick={() => player.enqueue([r.track])} title={t('Add to the end of the play queue')} aria-label={t('Add to the end of the play queue')}>＋</button>}{r.status === 'ready' && <button className="mini" onClick={() => player.play(r.track, ready)} aria-label={playingId === r.id && !isPaused ? t('Pause') : t('Play')}>{playingId === r.id && !isPaused ? '⏸' : '▶'}</button>}</td>
          <td><Stars value={r.rating} onChange={(v) => onPatch([{ projectId: r.albumId, trackIds: [r.id] }], { rating: v })} size={12} /></td>
          <td><button className="fav" onClick={() => onPatch([{ projectId: r.albumId, trackIds: [r.id] }], { fav: !r.fav })} aria-pressed={r.fav} title={r.fav ? t('Unfavorite') : t('Favorite')} style={{ color: r.fav ? 'var(--bad)' : 'var(--dim)' }}>{r.fav ? '♥' : '♡'}</button></td>
          <td className="lib-cell"><a href="#" onClick={(e) => { e.preventDefault(); onOpenAlbum(r.albumId, r.id); }} title={t('{title} — show this track in its album', { title: r.title || t('(untitled)') })}>{r.title || t('(untitled)')}</a></td>
          <td className="lib-cell"><a href="#" onClick={(e) => { e.preventDefault(); onOpenAlbum(r.albumId); }} title={r.album}>{r.album}</a></td>
          <td className="lib-cell dim" title={r.group}>{r.group}</td>
          <td className="dim">{r.n}</td>
          <td><TypeBadge type={r.type} /></td>
          <td style={{ color: r.status === 'gap' ? 'var(--warn)' : r.status === 'ready' ? 'var(--good)' : 'var(--dim)' }}>{STATUS[r.status]}</td>
          <td className="dim">{r.ms ? fmtDuration(r.ms) : ''}</td>
          <td>{r.qc && <span className="badge" style={{ color: r.qc === 'A' || r.qc === 'B' ? 'var(--good)' : r.qc === 'C' ? 'var(--warn)' : 'var(--bad)' }}>{r.qc}</span>}</td>
          <td className="dim">{r.takes > 1 ? r.takes : ''}</td>
          <td>{r.genre}</td>
          <td>{r.year}</td>
          <td>{r.url && <a href={r.url} target="_blank" rel="noopener noreferrer" title={r.url}>↗</a>}</td>
          <td className="lib-prompt" title={r.prompt}>{r.prompt}</td>
          <td className="lib-prompt" title={r.notes}>{r.notes}</td>
        </tr>
      ))}
    </tbody>
  ), [rows, shown, sel, anchor, playingId, isPaused, ready, onPatch, onOpenAlbum]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="lib">
      <div className="row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 20 }}>{t('📊 Library')}</h2>
        <div className="grow" />
        <button className="mini" onClick={() => setShowStats((v) => !v)} aria-expanded={showStats}>{showStats ? t('Hide stats') : t('Show stats')}</button>
        <button className="mini" onClick={csv} disabled={!rows.length} title={t('The tracks listed below, as a spreadsheet file')}>{t('⤓ CSV')}</button>
        <button className="mini" onClick={() => download(new Blob([JSON.stringify(logbook(projects, groups), null, 2)], { type: 'application/json' }), `musicstudio-logbook-${new Date().toISOString().slice(0, 10)}.json`)} title={t('Everything about every track — prompts, plans, lyrics, seeds, models, quality, takes, files, ratings, notes')}>{t('⤓ Logbook')}</button>
        <button className="primary" onClick={() => player.playQueue(ready)} disabled={!ready.length}>{filtered ? t('▶ Play filtered ({count})', { count: ready.length }) : t('▶ Play all ({count})', { count: ready.length })}</button>
      </div>

      <div className="lib-filters">
        <input type="search" value={f.q} onChange={set('q')} placeholder={t('Search titles, albums, prompts, genres, links…')} aria-label={t('Search the library')} style={{ flex: 3 }} />
        <select value={f.group} onChange={set('group')} aria-label={t('Group')}><option value="">{t('All groups')}</option>{groupOpts.map((g) => <option key={g} value={g}>{g}</option>)}</select>
        <select value={f.type} onChange={set('type')} aria-label={t('Type')}><option value="">{t('All types')}</option><option value="music">{t('Song')}</option><option value="dialog">{t('Dialog')}</option><option value="upload">{t('Upload')}</option><option value="sfx">{t('Sound effect')}</option></select>
        <select value={f.status} onChange={set('status')} aria-label={t('Status')}><option value="">{t('Any status')}</option><option value="ready">{t('Ready')}</option><option value="gap">{t('Gap (to generate)')}</option><option value="empty">{t('Empty')}</option></select>
        <label className="row" style={{ margin: 0, whiteSpace: 'nowrap' }}><input type="checkbox" style={{ width: 'auto' }} checked={f.fav} onChange={set('fav')} />{' '}{t('★ only')}</label>
        <select value={f.minRating} onChange={set('minRating')} aria-label={t('Rating')} style={{ maxWidth: 130 }}><option value={0}>{t('Any rating')}</option>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{'★'.repeat(n)}{n < 5 ? t(' or more') : ''}</option>)}</select>
        {filtered && <button className="mini" onClick={() => setF(NOF)}>{t('Clear')}</button>}
      </div>

      {showStats && (
        <>
          <div className="cards">
            <div className="card"><div className="dim">{t('Albums')}</div><div className="big">{s.albums}</div></div>
            <div className="card"><div className="dim">{t('Songs ready')}</div><div className="big">{s.ready}<span className="dim" style={{ fontSize: 14 }}> / {s.tracks}</span></div></div>
            <div className="card"><div className="dim">{t('Listening time')}</div><div className="big">{fmtDuration(s.ms)}</div></div>
            <div className="card"><div className="dim">{t('Gaps')}</div><div className="big" style={{ color: s.gaps ? 'var(--warn)' : undefined }}>{s.gaps}</div><div className="dim" style={{ fontSize: 11 }}>{t('≈ {usd} to generate', { usd: fmtUsd(s.gapCost) })}</div></div>
            <div className="card"><div className="dim">{t('Favorites')}</div><div className="big">{s.favs}</div></div>
          </div>
          <div className="lib-breakdowns">
            {parts.map(({ label, b }) => {
              const max = Math.max(1, ...b.map((x) => x.ms || x.n));
              return (
                <div key={label} className="card">
                  <div className="dim" style={{ marginBottom: 6 }}>{label}</div>
                  <div className="days">
                    {b.map((x) => (
                      <div key={x.k} className="day" title={t('{ready}/{n} ready · {duration}', { ready: x.ready, n: x.n, duration: fmtDuration(x.ms) })}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.k}</span>
                        <div className="bar"><div style={{ width: `${((x.ms || x.n) / max) * 100}%` }} /></div>
                        <span className="cost">{x.ms ? fmtDuration(x.ms) : t.n('{n} track', '{n} tracks', x.n)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Always there (it never makes the table jump): how many tracks, or what to do with the ticked ones. */}
      <div className={`row lib-count${sel.size ? ' on' : ''}`}>
        {sel.size ? (
          <>
            <b>{t('{size} selected', { size: sel.size })}</b>
            <button className="mini" disabled={!chosenReady.length} onClick={() => player.playQueue(chosenReady)}>{t('▶ Play')}</button>
            <button className="mini" disabled={!chosenReady.length} onClick={() => player.enqueue(chosenReady)}>{t('＋♫ Queue')}</button>
            <button className="mini" disabled={!chosenGaps.length} onClick={() => onGenerate(byAlbum(chosenGaps))}>{t('⚡ Generate gaps ({count})', { count: chosenGaps.length })}</button>
            <select value="" onChange={(e) => { if (e.target.value !== '') onPatch(byAlbum(chosen), { rating: +e.target.value }); }} style={{ width: 'auto' }} aria-label={t('Rate the selected tracks')}><option value="">{t('★ Rate…')}</option>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{'★'.repeat(n)}</option>)}<option value="0">{t('clear rating')}</option></select>
            <button className="mini" onClick={() => onPatch(byAlbum(chosen), { fav: !chosen.every((r) => r.fav) })}>{chosen.every((r) => r.fav) ? t('♡ Unfavorite') : t('♥ Favorite')}</button>
            {statics.length > 0 && <select value="" onChange={(e) => { if (e.target.value) onAddToPlaylist(chosen.map((r) => ({ projectId: r.albumId, trackId: r.id })), e.target.value); }} style={{ width: 'auto' }} aria-label={t('Add the selected tracks to a playlist')}><option value="">{t('＋ Playlist…')}</option>{statics.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
            <div className="grow" />
            <button className="mini" onClick={() => setSel(new Set())}>{t('Clear selection')}</button>
          </>
        ) : (
          <span className="dim">{filtered ? t('{count} of {total} tracks match', { count: rows.length, total: all.length }) : t.n('{n} track', '{n} tracks', all.length)}</span>
        )}
      </div>
      <div className="lib-table">
        <table>
          <thead><tr>
            <th><input type="checkbox" style={{ width: 'auto' }} title={t('Select every track listed')} aria-label={t('Select every track listed')} checked={!!rows.length && rows.every((r) => sel.has(key(r)))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map(key)) : new Set())} /></th>
            <th />
            {COLS.map((c) => <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}><button className="link" onClick={() => by(c.key)} title={c.name ? t('Sort by {name}', { name: c.name }) : t('Sort by {name}', { name: c.label })}>{c.label}{sort.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>)}
          </tr></thead>
          {body}
        </table>
        {!rows.length && <div className="empty">{all.length ? t('Nothing matches these filters.') : t('No tracks in the library yet.')}</div>}
        {rows.length > shown && (
          <p className="note" style={{ textAlign: 'center' }}>
            {t('Showing {shown} of {count}.', { shown, count: rows.length })}{' '}
            <button className="mini" onClick={() => setShown((n) => n + PAGE)}>{t('Show {n} more', { n: Math.min(PAGE, rows.length - shown) })}</button>{' '}
            <button className="mini" onClick={() => setShown(rows.length)}>{t('Show all')}</button>
          </p>
        )}
      </div>
    </div>
  );
}
