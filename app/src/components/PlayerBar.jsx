import { useEffect, useRef, useState } from 'react';
import { usePlayer, usePlayerTime } from './usePlayer.js';
import { t } from '../i18n.js';

const fmtClock = (s) => { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const on = (b) => (b ? { color: 'var(--accent)', borderColor: 'var(--accent)' } : undefined);

// The seek row alone follows the position (it changes several times a second).
function Seek({ seek }) {
  const { cur, dur } = usePlayerTime();
  return (
    <div className="pb-seek">
      <span className="dim">{fmtClock(cur)}</span>
      <input type="range" min="0" max={dur || 0} step="0.01" value={Math.min(cur, dur || 0)} onChange={(e) => seek(+e.target.value)} aria-label={t('Position in the song')} />
      <span className="dim">{fmtClock(dur)}</span>
    </div>
  );
}

// The persistent mini-player along the bottom: what's playing (click it to see the song in its
// album), transport + seek + volume, and an editable "Up next" queue panel. Stays put while you
// navigate. `info(trackId)` → { title, album, artist, albumId, track } from the live library, so
// titles stay current, deleted songs leave the queue and replaced audio is picked up.
export default function PlayerBar({ info, onOpenAlbum }) {
  const p = usePlayer();
  const [open, setOpen] = useState(false);
  const panel = useRef(null), nowRow = useRef(null);
  useEffect(() => { p.setLookup(info); p.sync(); }, [info]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = p.queue.length > 0;
  useEffect(() => { document.documentElement.style.setProperty('--bar', shown ? '62px' : '0px'); if (!shown) setOpen(false); }, [shown]);
  const tk = p.queue[p.index];
  const meta = (x) => ({ title: x?.title, ...(info?.(x?.id) || {}) });
  const m = meta(tk);

  // The queue panel closes on Escape or a click elsewhere, and opens with the current song in view.
  useEffect(() => {
    if (!open) return;
    nowRow.current?.scrollIntoView({ block: 'center' });
    const away = (e) => { if (!panel.current?.contains(e.target) && !e.target.closest?.('.pb-queue-btn')) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape' && !document.querySelector('.backdrop, :popover-open')) setOpen(false); };
    document.addEventListener('pointerdown', away); window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [open]);

  // Keyboard media keys, headset buttons and the system's now-playing card.
  useEffect(() => {
    const ms = navigator.mediaSession; if (!ms || typeof MediaMetadata === 'undefined') return;
    try { ms.metadata = tk ? new MediaMetadata({ title: m.title || '', artist: m.artist || '', album: m.album || '' }) : null; } catch { /* not supported */ }
  }, [tk?.id, m.title, m.album, m.artist]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const ms = navigator.mediaSession; if (!ms) return;
    const set = (k, fn) => { try { ms.setActionHandler(k, fn); } catch { /* this browser lacks the action */ } };
    set('play', () => p.playPause(true)); set('pause', () => p.playPause(false));
    set('previoustrack', () => p.prev()); set('nexttrack', () => p.next()); set('seekto', (d) => p.seek(d.seekTime));
    return () => { for (const k of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto']) set(k, null); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!shown) return null;
  const repeatTitle = p.repeat === 'one' ? t('Repeat: this song') : p.repeat === 'all' ? t('Repeat: the whole queue') : t('Repeat: off');
  return (
    <>
      {open && (
        <div className="queue-panel" ref={panel}>
          <div className="row" style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
            <b>{t('Up next')}</b><span className="dim" style={{ fontSize: 12 }}>{t('{n} after this · {count} total', { n: p.queue.length - p.index - 1, count: p.queue.length })}</span>
            <div className="grow" />
            <button className="mini" onClick={p.clearUpcoming} disabled={p.index >= p.queue.length - 1}>{t('Clear upcoming')}</button>
            <button className="mini" onClick={() => setOpen(false)} aria-label={t('Close')} title={t('Close')}>✕</button>
          </div>
          <div style={{ overflowY: 'auto', maxHeight: '50vh' }}>
            {p.queue.map((x, i) => {
              const mx = meta(x);
              return (
                <div key={x.id + ':' + i} ref={i === p.index ? nowRow : null} className={`queue-row${i === p.index ? ' now' : ''}${i < p.index ? ' past' : ''}`}>
                  <span className="dim" style={{ width: 26, textAlign: 'end', fontSize: 11 }}>{i === p.index ? (p.paused ? '❚❚' : '♪') : i + 1}</span>
                  <button className="grow link" style={{ minWidth: 0 }} onClick={() => p.playIndex(i)} title={t('Play this')}>
                    <div className="ell">{mx.title || t('Untitled')}</div>
                    <div className="ell dim" style={{ fontSize: 11 }}>{mx.album || ''}</div>
                  </button>
                  <span className="dim" style={{ fontSize: 11 }}>{x.durationMs ? fmtClock(x.durationMs / 1000) : ''}</span>
                  <button className="mini" onClick={() => p.moveItem(i, -1)} disabled={!i} title={t('Move up')}>▲</button>
                  <button className="mini" onClick={() => p.moveItem(i, 1)} disabled={i === p.queue.length - 1} title={t('Move down')}>▼</button>
                  <button className="mini" onClick={() => p.removeAt(i)} title={t('Remove from queue')}>✕</button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="player-bar" role="region" aria-label={t('Player')}>
        <button className="pb-now link" disabled={!m.albumId} onClick={() => onOpenAlbum(m.albumId, tk.id)} title={m.albumId ? t('{title} — show this song in its album', { title: m.title || t('Untitled') }) : m.title}>
          <div className="ell" style={{ fontWeight: 600 }}>{m.title || t('Untitled')}</div>
          <div className="ell dim" style={{ fontSize: 12 }}>{m.album || ''}</div>
        </button>
        <div className="pb-controls">
          <button className="mini pb-extra" onClick={p.toggleShuffle} title={t('Shuffle upcoming')} aria-pressed={p.shuffle} style={on(p.shuffle)}>🔀</button>
          <button className="mini" onClick={p.prev} title={t('Previous (←)')}>⏮</button>
          <button onClick={p.togglePause} title={t('Play / pause (Space)')} aria-label={p.paused ? t('Play') : t('Pause')} className="primary" style={{ minWidth: 40 }}>{p.paused ? '▶' : '⏸'}</button>
          <button className="mini" onClick={p.next} disabled={p.index >= p.queue.length - 1 && p.repeat !== 'all'} title={t('Next (→)')}>⏭</button>
          <button className="mini pb-extra" onClick={p.cycleRepeat} title={repeatTitle} aria-pressed={p.repeat !== 'off'} style={on(p.repeat !== 'off')}>{p.repeat === 'one' ? '🔂' : '🔁'}</button>
        </div>
        <Seek seek={p.seek} />
        <label className="pb-vol pb-extra" title={t('Volume')}>
          <span aria-hidden="true">{p.volume === 0 ? '🔇' : '🔊'}</span>
          <input type="range" min="0" max="1" step="0.02" value={p.volume} onChange={(e) => p.setVolume(e.target.value)} aria-label={t('Volume')} />
        </label>
        <button className={`mini pb-queue-btn${open ? ' primary' : ''}`} onClick={() => setOpen((v) => !v)} title={t('Show / edit the queue')} aria-expanded={open}>☰ {p.index + 1}/{p.queue.length}</button>
        <button className="mini" onClick={p.stop} title={t('Stop and clear the queue')}>✕</button>
      </div>
    </>
  );
}
