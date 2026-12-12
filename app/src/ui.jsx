import { useEffect, useRef, useState } from 'react';
import Dialog from './components/Dialog.jsx';
import { t } from './i18n.js';

// The app's own questions, messages and pop-up menus (the shared font.js has none), so nothing uses
// the browser's blocking confirm/prompt/alert boxes. Any module calls these; <UiHost/> — mounted once,
// last, in App — draws them.
//   await ask.confirm(message, { title, ok, danger })   → true | false
//   await ask.prompt(message, value, { title, ok })     → the text | null
//   toast(text, { tone: 'error', action: { label, run }, onExpire })   — onExpire runs when it leaves unused
//   openMenu(anchorElementOr{x,y}, [{ label, run, icon, hint, checked, danger, disabled } | '-' | { heading }])
let host = null;
export const ask = {
  confirm: (message, o = {}) => (host ? host.ask({ ...o, message }) : Promise.resolve(false)),
  prompt: (message, value = '', o = {}) => (host ? host.ask({ ...o, message, input: true, value }) : Promise.resolve(null)),
};
export const toast = (text, o = {}) => { host?.toast(text, typeof o === 'string' ? { tone: o } : o); };
export const openMenu = (at, items) => { host?.menu(at, items.filter(Boolean)); };

let seq = 0;

function AskDialog({ q, done }) {
  const [v, setV] = useState(q.value || '');
  const yes = () => done(q.input ? v : true), no = () => done(q.input ? null : false);
  const once = (e) => { if (e.repeat) e.preventDefault(); }; // a key still held down from opening this must not answer it
  return (
    <Dialog title={q.title || t('Please confirm')} onClose={no} width={460}
      footer={<><button onClick={no} onKeyDown={once} autoFocus={!!q.danger && !q.input}>{q.cancel || t('Cancel')}</button>
        <button className={q.danger ? 'primary danger' : 'primary'} autoFocus={!q.danger && !q.input} onClick={yes} onKeyDown={once}>{q.ok || t('OK')}</button></>}>
      <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{q.message}</p>
      {q.input && <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) yes(); }} style={{ marginTop: 10 }} />}
    </Dialog>
  );
}

function Menu({ m, onClosing, onClosed }) {
  const ref = useRef(null), picked = useRef(false);
  useEffect(() => {
    const el = ref.current;
    // `beforetoggle` runs at once, `toggle` a moment later: the click on the menu's own button that
    // closed it must be recognised before that same click asks to open it again.
    const closing = (e) => { if (e.newState === 'closed' && !picked.current) onClosing(); };
    const closed = (e) => { if (e.newState === 'closed') onClosed(); };
    el.addEventListener('beforetoggle', closing); el.addEventListener('toggle', closed);
    try { el.showPopover(); } catch { /* no Popover API: it shows as a plain box */ }
    // under the anchor (or at the pointer), nudged to stay inside the window
    const r = m.at?.getBoundingClientRect ? m.at.getBoundingClientRect() : { left: m.at.x, right: m.at.x, top: m.at.y, bottom: m.at.y };
    const w = el.offsetWidth, h = el.offsetHeight, rtl = document.documentElement.dir === 'rtl';
    const x = Math.max(8, Math.min(rtl ? r.right - w : r.left, window.innerWidth - w - 8));
    const y = r.bottom + 4 + h > window.innerHeight - 8 ? Math.max(8, r.top - 4 - h) : r.bottom + 4;
    el.style.left = `${x}px`; el.style.top = `${y}px`;
    el.querySelector('button:not(:disabled)')?.focus();
    return () => { el.removeEventListener('beforetoggle', closing); el.removeEventListener('toggle', closed); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onKey = (e) => {
    const bs = [...ref.current.querySelectorAll('button:not(:disabled)')], i = bs.indexOf(document.activeElement);
    const to = e.key === 'ArrowDown' ? bs[(i + 1) % bs.length] : e.key === 'ArrowUp' ? bs[(i - 1 + bs.length) % bs.length] : e.key === 'Home' ? bs[0] : e.key === 'End' ? bs[bs.length - 1] : null;
    if (to) { e.preventDefault(); to.focus(); }
  };
  // An item may open another menu on the same button ("Move to…"), so a pick is not a "closed by its button".
  const pick = (it) => { picked.current = true; try { ref.current.hidePopover(); } catch { onClosed(); } it.run?.(); };
  return (
    <div ref={ref} popover="auto" className="menu" role="menu" onKeyDown={onKey}>
      {m.items.map((it, i) => (it === '-' ? <hr key={i} /> : it.heading ? <div key={i} className="menu-h">{it.heading}</div> : (
        <button key={i} role={it.checked != null ? 'menuitemcheckbox' : 'menuitem'} aria-checked={it.checked != null ? !!it.checked : undefined} disabled={!!it.disabled} className={it.danger ? 'danger' : undefined} title={it.title} onClick={() => pick(it)}>
          <span className="mi" aria-hidden="true">{it.checked != null ? (it.checked ? '✓' : '') : it.icon || ''}</span>
          <span className="grow">{it.label}</span>
          {it.hint && <kbd>{it.hint}</kbd>}
        </button>
      )))}
    </div>
  );
}

export function UiHost() {
  const [asks, setAsks] = useState([]);
  const [toasts, setToasts] = useState([]);
  const [menu, setMenu] = useState(null);
  const live = useRef(new Map()); // toast id → { timer, onExpire }
  const lastMenu = useRef({ at: null, t: 0 });

  const endToast = (id, used = false) => {
    const x = live.current.get(id); if (!x) return;
    clearTimeout(x.timer); live.current.delete(id);
    setToasts((ts) => ts.filter((y) => y.id !== id));
    if (!used) x.onExpire?.();
  };
  useEffect(() => {
    host = {
      ask: (q) => new Promise((resolve) => setAsks((qs) => [...qs, { ...q, id: ++seq, resolve }])),
      toast: (text, o) => {
        const id = ++seq, ms = o.ms || (o.action ? 9000 : o.tone === 'error' ? 7000 : 4000);
        // a plain message replaces the previous plain one; ones with an action (Undo) stay their full time, four at most
        for (const [yid, y] of [...live.current]) if (!y.action && !o.action) endToast(yid);
        while (live.current.size >= 4) endToast(live.current.keys().next().value);
        live.current.set(id, { action: !!o.action, onExpire: o.onExpire, timer: setTimeout(() => endToast(id), ms) });
        setToasts((ts) => [...ts, { ...o, id, text }]);
      },
      menu: (at, items) => {
        if (lastMenu.current.at === at && performance.now() - lastMenu.current.t < 250) return; // the click that closed it
        setMenu({ id: ++seq, at, items });
      },
    };
    // leaving the page: let pending "undo" windows finish their clean-up
    const flush = () => { for (const id of [...live.current.keys()]) endToast(id); };
    window.addEventListener('pagehide', flush);
    return () => { host = null; window.removeEventListener('pagehide', flush); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {asks.map((q) => <AskDialog key={q.id} q={q} done={(v) => { setAsks((qs) => qs.filter((x) => x.id !== q.id)); q.resolve(v); }} />)}
      {menu && <Menu key={menu.id} m={menu} onClosing={() => { lastMenu.current = { at: menu.at, t: performance.now() }; }} onClosed={() => setMenu((cur) => (cur?.id === menu.id ? null : cur))} />}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className={`toast${x.tone ? ' ' + x.tone : ''}`}>
            <span className="grow">{x.text}</span>
            {x.action && <button className="mini primary" onClick={() => { endToast(x.id, true); x.action.run(); }}>{x.action.label}</button>}
            <button className="mini" onClick={() => endToast(x.id)} aria-label={t('Dismiss')} title={t('Dismiss')}>✕</button>
          </div>
        ))}
      </div>
    </>
  );
}
