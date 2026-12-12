import { useEffect, useId, useRef } from 'react';
import { ask } from '../ui.jsx';
import { t } from '../i18n.js';

const stack = []; // the open dialogs, topmost last: only that one answers Escape and Tab
const CAN_FOCUS = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, iframe, [tabindex]:not([tabindex="-1"])';

// A modal dialog. Focus moves in when it opens, Tab stays inside, and focus goes back where it was on
// close. Escape or a click on the backdrop closes it; with `guard`, that first asks before throwing
// away anything typed in it (the ✕ and the dialog's own buttons close at once).
// ponytail: a styled div, not <dialog>.showModal() — the house font.js overlays (About, update notice)
// live in the page, and a top-layer modal would cover them and make them unclickable.
export default function Dialog({ title, onClose, children, footer, width = 560, guard = false }) {
  const box = useRef(null), dirty = useRef(false), close = useRef(onClose), id = useId(), before = useRef(undefined);
  close.current = onClose;
  // Where focus was when the dialog opened — read while rendering, before an autoFocus inside moves it.
  if (before.current === undefined) before.current = typeof document !== 'undefined' ? document.activeElement : null;
  const tryClose = async () => {
    if (guard && dirty.current && !(await ask.confirm(t('What you typed in this window will be lost.'), { title: t('Discard changes?'), ok: t('Discard'), danger: true }))) return;
    close.current?.();
  };
  useEffect(() => {
    const me = {}, el = box.current;
    stack.push(me);
    if (!el.contains(document.activeElement)) el.focus();
    const onKey = (e) => {
      if (stack[stack.length - 1] !== me || document.querySelector(':popover-open')) return;
      if (e.key === 'Escape') { e.stopPropagation(); tryClose(); return; }
      if (e.key !== 'Tab') return;
      const f = [...el.querySelectorAll(CAN_FOCUS)].filter((x) => x.getClientRects().length);
      const a = document.activeElement, first = f[0], last = f[f.length - 1];
      if (a && a !== document.body && !a.closest('#root')) return; // focus is in a house panel (About, update notice) shown over this: leave its Tab alone
      if (!f.length || !el.contains(a)) { e.preventDefault(); (first || el).focus(); }
      else if (e.shiftKey && (a === first || a === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); stack.splice(stack.indexOf(me), 1); const b = before.current; if (b?.isConnected) b.focus?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) tryClose(); }}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} style={{ maxWidth: width }} onInput={() => { dirty.current = true; }}>
        <div className="dialog-h"><h2 id={id}>{title}</h2><button className="mini" onClick={onClose} aria-label={t('Close')} title={t('Close')}>✕</button></div>
        <div className="dialog-b">{children}</div>
        {footer && <div className="dialog-f">{footer}</div>}
      </div>
    </div>
  );
}
