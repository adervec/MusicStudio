// Translation (house standard #20): the app is written in English and the English text IS the key —
// t('Saved {n} songs', { n }), plurals with t.n('{n} song', '{n} songs', n). font.js loads this
// language's locales/<lang>.json and provides window.t; main.jsx waits for it before rendering, so
// module-level labels are translated too. Outside the browser (tests) this is plain English.
const interp = (s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(p, k) ? String(p[k]) : m)) : String(s));
const host = () => (typeof window !== 'undefined' && typeof window.appFont?.t === 'function' ? window.appFont.t : null);

export function t(key, params) { const h = host(); return h ? h(key, params) : interp(key, params); }
t.n = (one, other, n, params) => { const h = host(); return h?.n ? h.n(one, other, n, params) : interp(n === 1 ? one : other, { n, ...params }); };

// Numbers, dates and money in the reader's shared locale (font.js appFont.fmt / locale()).
const loc = () => (typeof window !== 'undefined' && window.appFont?.locale?.()) || undefined;
export const fmtNum = (n, max = 2) => { try { return new Intl.NumberFormat(loc(), { maximumFractionDigits: max }).format(n); } catch { return String(n); } };
// Dates go through appFont.fmt (house standard 28: ISO 8601 unless the reader picked Regional).
// Outside the browser (tests) a plain local ISO string.
const asDate = (d) => (d instanceof Date ? d : new Date(d));
const p2 = (n) => String(n).padStart(2, '0');
const isoLocal = (x) => `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())} ${p2(x.getHours())}:${p2(x.getMinutes())}`;
const fmt = () => (typeof window !== 'undefined' && window.appFont?.fmt) || null;
export const fmtDate = (d) => { const x = asDate(d); if (isNaN(x)) return ''; try { return fmt()?.date ? fmt().date(x) : isoLocal(x).slice(0, 10); } catch { return ''; } };
export const fmtDateTime = (d) => { const x = asDate(d); if (isNaN(x)) return ''; try { return fmt()?.dateTime ? fmt().dateTime(x) : isoLocal(x); } catch { return ''; } };
