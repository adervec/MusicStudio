import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { fmtDuration } from '../state/pricing.js';
import { isGap, duplicateIds } from '../album/skeleton.js';
import { treeRows, searchAlbums, byName } from '../album/tree.js';
import { descendantIds } from '../album/library.js';
import { usePlayer } from './usePlayer.js';
import { openMenu } from '../ui.jsx';
import { t } from '../i18n.js';

// The library tree: groups can hold sub-groups and albums, arbitrarily deep. Flat data (groups and
// albums carry parentId) drawn as a flat list of rows — only what is under an open group — sorted by
// name like the folders on disk. Names always show; actions sit in a hover/keyboard "⋯" menu (also
// right-click). Drag a row onto a group to move it; F2 or a double-click renames in place.
// One Tab stop: arrow keys walk the tree, Enter opens, Delete deletes.
const keyOf = (kind, id) => (kind === 'group' ? 'g:' : kind === 'album' ? 'a:' : 'pl:') + id;
let drag = null; // { kind, id } of the row being dragged (a drop can't read the payload until it lands)

function RenameInput({ value, onDone }) {
  const [v, setV] = useState(value || '');
  const done = useRef(false);
  const finish = (save) => { if (done.current) return; done.current = true; onDone(save ? v.trim() : null); };
  return (
    <input className="tree-rename" autoFocus value={v} aria-label={t('Name')} onFocus={(e) => e.target.select()} onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onBlur={() => finish(true)}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); }} />
  );
}

const Row = memo(function Row({ kind, item, depth, open, active, tab, renaming, drop, gaps, playing, busy, hits, h }) {
  const name = kind === 'group' ? item.name : item.title || t('Untitled');
  const tracks = kind === 'album' ? item.tracks || [] : null;
  const dups = tracks ? duplicateIds(tracks).size : 0;
  const tip = tracks ? `${name}\n${t('{count} tr · {duration}', { count: tracks.length, duration: fmtDuration(tracks.reduce((s, tk) => s + (tk.clipId ? tk.durationMs || 0 : 0), 0)) })}${gaps ? ' ' + t.n('· {n} gap', '· {n} gaps', gaps) : ''}` : name;
  return (
    <div role="treeitem" aria-level={depth + 1} aria-expanded={kind === 'group' ? !!open : undefined} aria-selected={!!active} data-key={keyOf(kind, item.id)} tabIndex={tab ? 0 : -1}
      className={`tree-row ${kind}${active ? ' active' : ''}${drop ? ' drop' : ''}`} style={{ paddingInlineStart: 4 + depth * 14 }} title={tip} draggable={!renaming}
      onClick={() => h.click(kind, item)} onDoubleClick={() => h.rename(kind, item)} onFocus={(e) => { if (e.target === e.currentTarget) h.focus(kind, item); }}
      onContextMenu={(e) => { e.preventDefault(); h.menu(kind, item, { x: e.clientX, y: e.clientY }); }}
      onDragStart={(e) => h.dragStart(e, kind, item)} onDragOver={(e) => h.dragOver(e, kind, item)} onDrop={(e) => h.drop(e, kind, item)} onDragEnd={() => h.dragEnd()}>
      {kind === 'group'
        ? <button className="twisty" tabIndex={-1} aria-label={open ? t('Collapse') : t('Expand')} onClick={(e) => { e.stopPropagation(); h.toggle(item.id); }}>{open ? '▾' : '▸'}</button>
        : <span className="twisty" />}
      <span aria-hidden="true">{kind === 'group' ? '📁' : '🎵'}</span>
      {renaming ? <RenameInput value={kind === 'group' ? item.name : item.title} onDone={(v) => h.renamed(kind, item, v)} /> : <span className="tree-name">{name}</span>}
      {!renaming && (
        <span className="tree-meta">
          {busy && <span className="tree-now" title={t('Generating')}>✦</span>}
          {playing && <span className="tree-now" title={t('Playing')}>♪</span>}
          {hits > 0 && <span title={t.n('{n} matching song', '{n} matching songs', hits)}>{hits}♫</span>}
          {tracks && <span>{tracks.length}</span>}
          {gaps > 0 && <span className="tree-warn" title={t.n('{n} song still to generate', '{n} songs still to generate', gaps)}>{gaps}⚡</span>}
          {dups > 0 && <span className="tree-warn" title={t('{d} duplicate track(s)', { d: dups })}>⚠{dups}</span>}
        </span>
      )}
      {!renaming && (
        <span className="tree-actions">
          {kind === 'group' && <button className="mini" tabIndex={-1} title={t('New album in group')} onClick={(e) => { e.stopPropagation(); h.newAlbum(item.id); }}>＋♪</button>}
          <button className="mini" tabIndex={-1} title={t('More actions')} aria-haspopup="menu" onClick={(e) => { e.stopPropagation(); h.menu(kind, item, e.currentTarget); }}>⋯</button>
        </span>
      )}
    </div>
  );
});

function Sidebar({ groups, projects, playlists, activeId, activeGroupId, activePlaylistId, expanded, onExpanded, busy, albumOfTrack, act }) {
  const [q, setQ] = useState('');
  const [gapFilter, setGapFilter] = useState('all'); // 'all' | 'gaps' | 'complete'
  const [renaming, setRenaming] = useState(null);    // row key being renamed in place
  const [focusKey, setFocusKey] = useState(null);    // the row that holds the tree's one Tab stop
  const [dropKey, setDropKey] = useState(null);      // 'g:<id>' | 'root' while dragging over a valid target
  const [dragKind, setDragKind] = useState(null);
  const tree = useRef(null), revealed = useRef(null);
  const player = usePlayer();
  const playingAlbum = player?.playing ? albumOfTrack(player.playing) : null;

  const gaps = useMemo(() => new Map(projects.map((a) => [a.id, (a.tracks || []).filter(isGap).length])), [projects]);
  const groupGaps = useMemo(() => { // a group's total includes everything under it
    const byId = new Map(groups.map((g) => [g.id, g])), tot = new Map();
    for (const a of projects) { const n = gaps.get(a.id); if (!n) continue; for (let g = byId.get(a.parentId), i = 0; g && i < 50; g = byId.get(g.parentId), i++) tot.set(g.id, (tot.get(g.id) || 0) + n); }
    return tot;
  }, [groups, projects, gaps]);
  const found = useMemo(() => searchAlbums(projects, q), [projects, q]);
  const rows = useMemo(() => {
    const keep = (a) => gapFilter === 'all' || (gapFilter === 'gaps' ? gaps.get(a.id) > 0 : !gaps.get(a.id));
    if (q.trim()) return projects.filter((a) => found.has(a.id) && keep(a)).sort((x, y) => byName(x.title, y.title)).map((a) => ({ kind: 'album', id: a.id, depth: 0, item: a }));
    return treeRows(groups, projects, expanded, keep);
  }, [groups, projects, expanded, q, gapFilter, gaps, found]);

  const rowEl = (key) => tree.current?.parentElement.querySelector(`[data-key="${CSS.escape(key)}"]`);
  const soon = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn)); // after the next paint
  const toggle = (id) => onExpanded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOpen = groups.length > 0 && groups.every((g) => expanded.has(g.id));

  // Opening an album anywhere (the Library, the player, a link) opens its groups here and scrolls to it.
  useEffect(() => {
    if (!activeId) { revealed.current = null; return; }
    if (revealed.current === activeId) return;
    const a = projects.find((p) => p.id === activeId); if (!a) return;
    revealed.current = activeId;
    const byId = new Map(groups.map((g) => [g.id, g])), chain = [];
    for (let g = byId.get(a.parentId), i = 0; g && i < 50; g = byId.get(g.parentId), i++) chain.push(g.id);
    if (chain.some((id) => !expanded.has(id))) onExpanded((s) => new Set([...s, ...chain]));
    soon(() => rowEl('a:' + activeId)?.scrollIntoView({ block: 'nearest' }));
  }, [activeId, projects, groups]); // eslint-disable-line react-hooks/exhaustive-deps

  async function newGroup(parentId) {
    const g = await act.newGroup(parentId); if (!g) return;
    setQ(''); setRenaming('g:' + g.id); // name it right where it appears
  }
  async function newPlaylist() { const pl = await act.newPlaylist(); if (pl) setRenaming('pl:' + pl.id); }

  // Which group a drop on this row would move the dragged item into; undefined = not allowed here.
  function dropTarget(kind, item) {
    if (!drag) return undefined;
    const gid = kind === 'group' ? item.id : item.parentId || null;
    if (drag.kind === 'album') { const a = projects.find((p) => p.id === drag.id); return !gid || !a || a.parentId === gid ? undefined : gid; }
    const g = groups.find((x) => x.id === drag.id);
    if (!g || !gid || (g.parentId || null) === gid || descendantIds(g.id, groups).has(gid)) return undefined;
    return gid;
  }
  // Delete (it asks first), then keep the keyboard in the tree: on the row if it is still there, else on its neighbour.
  function delRow(kind, item) {
    const k = keyOf(kind, item.id), i = rows.findIndex((r) => keyOf(r.kind, r.id) === k), near = i >= 0 ? rows[i + 1] || rows[i - 1] : null;
    Promise.resolve(kind === 'group' ? act.deleteGroup(item) : kind === 'album' ? act.deleteAlbum(item) : act.deletePlaylist(item))
      .then(() => soon(() => (rowEl(k) || (near && rowEl(keyOf(near.kind, near.id))))?.focus()));
  }
  function moveMenu(kind, item) {
    const banned = kind === 'group' ? descendantIds(item.id, groups) : new Set();
    return [
      { heading: t('Move “{name}” to', { name: kind === 'group' ? item.name : item.title || t('Untitled') }) },
      kind === 'group' && { icon: '⌂', label: t('Top level'), disabled: !item.parentId, run: () => act.move('group', item.id, null) },
      ...treeRows(groups, [], new Set(groups.map((g) => g.id))).map((r) => ({ icon: '📁', label: ' '.repeat(r.depth) + r.item.name, disabled: banned.has(r.id) || r.id === item.parentId, run: () => act.move(kind, item.id, r.id) })),
    ];
  }
  function menuFor(kind, item, at) {
    const k = keyOf(kind, item.id);
    if (kind === 'group') return [
      { icon: '♪', label: t('New album in group'), run: () => act.newAlbum(item.id) },
      { icon: '📁', label: t('New sub-group'), run: () => newGroup(item.id) },
      '-',
      { icon: '✎', label: t('Rename'), hint: 'F2', run: () => setRenaming(k) },
      { icon: '➜', label: t('Move to…'), run: () => openMenu(at, moveMenu(kind, item)) },
      { icon: '📂', label: t('Open folder'), run: () => act.copyGroupPath(item) },
      '-',
      { icon: '🗑', label: t('Delete group…'), hint: 'Del', danger: true, run: () => delRow('group', item) },
    ];
    if (kind === 'album') return [
      { icon: '✎', label: t('Rename'), hint: 'F2', run: () => setRenaming(k) },
      { icon: '⧉', label: t('Duplicate'), run: () => act.duplicateAlbum(item) },
      { icon: '➜', label: t('Move to…'), run: () => openMenu(at, moveMenu(kind, item)) },
      { icon: '📂', label: t('Open folder'), run: () => act.copyAlbumPath(item) },
      '-',
      { icon: '🗑', label: t('Delete album…'), hint: 'Del', danger: true, run: () => delRow('album', item) },
    ];
    return [
      { icon: '✎', label: t('Rename'), hint: 'F2', run: () => setRenaming(k) },
      { icon: '🗑', label: t('Delete playlist…'), hint: 'Del', danger: true, run: () => delRow('playlist', item) },
    ];
  }

  // Row handlers, on one object that never changes identity so rows re-render only when their own data does.
  const h = useRef({}).current;
  Object.assign(h, {
    toggle,
    newAlbum: (gid) => act.newAlbum(gid),
    click(kind, item) { if (kind === 'album') act.open(item.id); else { act.selectGroup(item); if (!expanded.has(item.id)) toggle(item.id); } },
    focus(kind, item) { setFocusKey(keyOf(kind, item.id)); },
    rename(kind, item) { setRenaming(keyOf(kind, item.id)); },
    renamed(kind, item, v) {
      setRenaming(null);
      if (v != null && v !== (kind === 'group' ? item.name : kind === 'album' ? item.title : item.name)) (kind === 'group' ? act.renameGroup(item, v) : kind === 'album' ? act.renameAlbum(item, v) : act.renamePlaylist(item, v));
      soon(() => rowEl(keyOf(kind, item.id))?.focus());
    },
    menu(kind, item, at) { openMenu(at, menuFor(kind, item, at)); },
    dragStart(e, kind, item) {
      drag = { kind, id: item.id }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', (kind === 'group' ? item.name : item.title) || '');
      setTimeout(() => setDragKind(kind), 0); // after the drag has begun: changing the page inside dragstart can cancel it
    },
    dragOver(e, kind, item) { const to = dropTarget(kind, item); if (to === undefined) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropKey !== 'g:' + to) setDropKey('g:' + to); },
    drop(e, kind, item) { const to = dropTarget(kind, item), d = drag; if (to === undefined) return; e.preventDefault(); h.dragEnd(); act.move(d.kind, d.id, to); },
    dragEnd() { drag = null; setDropKey(null); setDragKind(null); },
  });

  function onTreeKey(e) {
    const el = e.target; if (el.getAttribute?.('role') !== 'treeitem') return;
    const i = rows.findIndex((r) => keyOf(r.kind, r.id) === el.dataset.key), r = rows[i]; if (!r) return;
    const go = (j) => { const to = rows[Math.max(0, Math.min(rows.length - 1, j))]; if (to) rowEl(keyOf(to.kind, to.id))?.focus(); };
    const rtl = document.documentElement.dir === 'rtl', into = rtl ? 'ArrowLeft' : 'ArrowRight', out = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === into) { if (r.kind === 'group') { if (!r.open) toggle(r.id); else go(i + 1); } }
    else if (e.key === out) { if (r.kind === 'group' && r.open) toggle(r.id); else if (r.item.parentId) rowEl('g:' + r.item.parentId)?.focus(); }
    else if (e.key === 'Enter' || e.key === ' ') h.click(r.kind, r.item);
    else if (e.key === 'F2') setRenaming(el.dataset.key);
    else if (e.key === 'Delete') delRow(r.kind, r.item);
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) h.menu(r.kind, r.item, el);
    else return;
    e.preventDefault();
  }

  const tabKey = rows.some((r) => keyOf(r.kind, r.id) === focusKey) ? focusKey : rows.some((r) => r.kind === 'album' && r.id === activeId) ? 'a:' + activeId : rows[0] ? keyOf(rows[0].kind, rows[0].id) : null;
  const lists = useMemo(() => [...(playlists || [])].sort((a, b) => byName(a.name, b.name)), [playlists]);

  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <button className="primary grow" onClick={() => newGroup(null)}>{t('＋ Group')}</button>
        <button onClick={() => onExpanded(allOpen ? new Set() : new Set(groups.map((g) => g.id)))} disabled={!groups.length} title={allOpen ? t('Collapse all groups') : t('Expand all groups')} aria-label={allOpen ? t('Collapse all groups') : t('Expand all groups')}>{allOpen ? '⊟' : '⊞'}</button>
      </div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search albums and songs…')} aria-label={t('Search albums and songs…')} style={{ marginBottom: 6 }}
        onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } else if (e.key === 'ArrowDown' && rows[0]) { e.preventDefault(); rowEl(keyOf(rows[0].kind, rows[0].id))?.focus(); } }} />
      <select value={gapFilter} onChange={(e) => setGapFilter(e.target.value)} style={{ marginBottom: 8 }} title={t('Filter albums by generation status')}>
        <option value="all">{t('All albums')}</option>
        <option value="gaps">{t('Only with gaps')}</option>
        <option value="complete">{t('Only complete (no gaps)')}</option>
      </select>

      <div className="tree" role="tree" aria-label={t('Albums')} ref={tree} onKeyDown={onTreeKey}>
        {!groups.length && <p className="note">{t('Create a group first — every album lives in a group. Then use the group\'s ＋♪ to add albums.')}</p>}
        {q.trim() && !rows.length && <p className="note">{t('No albums match “{q}”.', { q: q })}</p>}
        {rows.map((r) => {
          const k = keyOf(r.kind, r.id);
          return <Row key={k} kind={r.kind} item={r.item} depth={r.depth} open={r.open} h={h} tab={k === tabKey} renaming={renaming === k}
            active={r.kind === 'album' ? r.id === activeId : r.id === activeGroupId} drop={dropKey === k}
            gaps={(r.kind === 'album' ? gaps.get(r.id) : groupGaps.get(r.id)) || 0} playing={r.kind === 'album' && r.id === playingAlbum} busy={r.kind === 'album' && busy.has(r.id)} hits={r.kind === 'album' ? found.get(r.id) || 0 : 0} />;
        })}
        {dragKind === 'group' && groups.find((g) => g.id === drag?.id)?.parentId && (
          <div className={`tree-root-drop${dropKey === 'root' ? ' drop' : ''}`} onDragOver={(e) => { e.preventDefault(); if (dropKey !== 'root') setDropKey('root'); }} onDragLeave={() => setDropKey(null)}
            onDrop={(e) => { e.preventDefault(); const d = drag; h.dragEnd(); if (d) act.move('group', d.id, null); }}>{t('⌂ Move to the top level')}</div>
        )}
      </div>

      <div className="row" style={{ marginTop: 16, marginBottom: 6 }}>
        <div className="section grow" style={{ margin: 0, border: 'none', paddingBottom: 0 }}>{t('Playlists')}</div>
        <button className="mini" onClick={newPlaylist} title={t('New playlist')} aria-label={t('New playlist')}>＋</button>
      </div>
      {!lists.length && <p className="note">{t('None yet.')}</p>}
      {lists.map((pl) => {
        const k = 'pl:' + pl.id;
        return (
          <div key={pl.id} role="button" tabIndex={0} data-key={k} className={`tree-row playlist${activePlaylistId === pl.id ? ' active' : ''}`} title={pl.name}
            onClick={() => act.selectPlaylist(pl)} onDoubleClick={() => setRenaming(k)} onContextMenu={(e) => { e.preventDefault(); h.menu('playlist', pl, { x: e.clientX, y: e.clientY }); }}
            onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act.selectPlaylist(pl); } else if (e.key === 'F2') setRenaming(k); else if (e.key === 'Delete') delRow('playlist', pl); }}>
            <span className="twisty" /><span aria-hidden="true">▤</span>
            {renaming === k ? <RenameInput value={pl.name} onDone={(v) => h.renamed('playlist', pl, v)} /> : <span className="tree-name">{pl.name}</span>}
            {renaming !== k && <span className="tree-meta">{pl.kind === 'static' ? (pl.items || []).length : t('auto')}</span>}
            {renaming !== k && <span className="tree-actions"><button className="mini" tabIndex={-1} title={t('More actions')} aria-haspopup="menu" onClick={(e) => { e.stopPropagation(); h.menu('playlist', pl, e.currentTarget); }}>⋯</button></span>}
          </div>
        );
      })}
    </div>
  );
}
export default memo(Sidebar);
