import { useState } from 'react';

// A number field you can actually type in. While it has focus the text is yours: "120" may pass
// through "1" and "12" without being pushed back to the minimum. Every value inside [min, max] is
// applied as you type; on leaving the field (or Enter) it settles on the nearest allowed value.
// Scrolling the page over it never changes the number.
export default function NumInput({ value, onChange, min = -Infinity, max = Infinity, ...rest }) {
  const [text, setText] = useState(null);
  const num = (s) => (String(s).trim() === '' ? NaN : Number(s));
  return (
    <input type="number" min={Number.isFinite(min) ? min : undefined} max={Number.isFinite(max) ? max : undefined} {...rest}
      value={text ?? String(value)}
      onChange={(e) => { const s = e.target.value; setText(s); const n = num(s); if (n >= min && n <= max) onChange(n); }}
      onBlur={() => { if (text == null) return; const n = num(text); setText(null); if (Number.isFinite(n)) { const c = Math.max(min, Math.min(max, n)); if (c !== value) onChange(c); } }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      onWheel={(e) => { if (document.activeElement === e.currentTarget) e.currentTarget.blur(); }} />
  );
}
