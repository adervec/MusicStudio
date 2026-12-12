import { usePlayer } from './usePlayer.js';
import { fmtDuration } from '../state/pricing.js';
import { isGap } from '../album/skeleton.js';
import { descendantIds } from '../album/library.js';
import AttachmentStrip from './AttachmentStrip.jsx';
import { Stars, NotesPanel, hasNotes } from './Rating.jsx';
import { groupRatings, albumRating } from '../album/taste.js';
import { useState } from 'react';
import TypeBadge from './TypeBadge.jsx';
import { byName } from '../album/tree.js';
import { t } from '../i18n.js';

// Read-only overview of a group: every album under it (recursively) with its songs, and a Play-all
// across the whole group. No editing — click an album to open it in the editor.
export default function GroupView({ group, groups, projects, onOpenAlbum, onCopyPath, onAttachments, onChangeGroup }) {
  const [notes, setNotes] = useState(false);
  const gr = groupRatings(groups, projects).get(group.id) || {};
  const player = usePlayer();

  const ids = descendantIds(group.id, groups);
  const albums = projects.filter((p) => ids.has(p.parentId)).sort((a, b) => byName(a.title, b.title)); // by name, as in the sidebar — not "last edited first"
  const allReady = albums.flatMap((a) => (a.tracks || []).filter((tk) => tk.clipId));
  const totalMs = allReady.reduce((s, tk) => s + (tk.durationMs || 0), 0);
  const gaps = albums.reduce((s, a) => s + (a.tracks || []).filter(isGap).length, 0);

  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <h2 style={{ fontSize: 20 }}>📁 {group.name}</h2>
        <Stars value={group.rating || 0} onChange={(v) => onChangeGroup({ rating: v })} calc={gr.calc} n={gr.n} size={16} />
        <button className={`mini${hasNotes(group) ? ' primary' : ''}`} onClick={() => setNotes((v) => !v)} title={t('Group notes, likes and dislikes')}>📝</button>
        <div className="grow" />
        <button className="mini" onClick={onAttachments} title={t('Liner notes, artwork or references for this whole set of albums')}>{t('📎 Attachments')}{group.attachments?.length ? ` (${group.attachments.length})` : ''}…</button>
        <button className="mini" onClick={onCopyPath} title={t('Open this group\'s folder in File Explorer (or copy its path)')}>{t('📂 Open folder')}</button>
        <button className="primary" onClick={() => player.playQueue(allReady)} disabled={!allReady.length}>{t('▶ Play all ({count})', { count: allReady.length })}</button>
      </div>
      <p className="note">{t.n('{n} album', '{n} albums', albums.length)}{' '}{t.n('· {n} song', '· {n} songs', allReady.length)} · {fmtDuration(totalMs)}{gaps > 0 && <span style={{ color: 'var(--warn)' }}>{' '}{t.n('· {n} gap', '· {n} gaps', gaps)}</span>}{' '}{t('· read-only')}</p>
      {notes && <NotesPanel obj={group} what="group" onChange={onChangeGroup} />}
      <AttachmentStrip list={group.attachments} />

      {!albums.length && <div className="empty">{t('No albums in this group yet.')}</div>}
      {albums.map((a) => (
        <div key={a.id} className="track">
          <div className="track-head">
            <button className="link grow ell" style={{ fontWeight: 600, textAlign: 'start' }} onClick={() => onOpenAlbum(a.id)} title={t('Open album')}>🎵 {a.title || t('Untitled')}</button>
            {(() => { const r = albumRating(a); return r.eff ? <span className="dim" style={{ fontSize: 12 }} title={r.mine ? t('your rating') : t('from {n2} rated songs', { n2: r.n })}>{(Math.round(r.eff * 10) / 10)}★{r.mine ? '' : '*'}</span> : null; })()}
            <span className="dim" style={{ fontSize: 12 }}>{(a.tracks || []).filter((tk) => tk.clipId).length}/{(a.tracks || []).length}</span>
            <button className="mini" onClick={() => onOpenAlbum(a.id)}>{t('Open ›')}</button>
          </div>
          {(a.tracks || []).map((tk) => (
            <div key={tk.id} className="row" style={{ padding: '3px 0', fontSize: 13 }}>
              <TypeBadge type={tk.type} />
              <button className="link grow ell" style={{ textAlign: 'start' }} onClick={() => onOpenAlbum(a.id, tk.id)} title={t('Show this track in its album')}>{tk.title || t('(untitled)')}</button>
              {tk.clipId
                ? <><span className="dim" style={{ fontSize: 12 }}>{fmtDuration(tk.durationMs)}</span><button className="mini" onClick={() => player.play(tk, allReady)} aria-label={player.playing === tk.id && !player.paused ? t('Pause') : t('Play')}>{player.playing === tk.id ? (player.paused ? '▶' : '⏸') : '▶'}</button></>
                : <span className="dim" style={{ fontSize: 12, color: 'var(--warn)' }}>{t('gap')}</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
