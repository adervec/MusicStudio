// Post kit: pictures and short videos for social posts, drawn from a song the reader already has.
// Everything here only reads the song; what it makes are copies. Pure helpers first (tested in
// wav.test.mjs), then the canvas drawing.

export const SHAPES = { tall: [1080, 1920], square: [1080, 1080], wide: [1920, 1080] };
export const CANVAS_LOOP = { w: 720, h: 1280, sec: 8 }; // Spotify Canvas: 9:16, 3 to 8 s, no sound
export const GIF = { w: 480, h: 480, sec: 4, fps: 10 };

const TAG = /^\[[^\]]*\]$/; // a section tag on its own line: [Verse 1]

// Lyrics → cards of at most `per` lines each (a blank line starts a new card; section tags are dropped).
export function stanzas(lyrics, per = 6, max = 20) {
  const out = [];
  for (const block of String(lyrics || '').split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter((l) => l && !TAG.test(l));
    for (let i = 0; i < lines.length; i += per) out.push(lines.slice(i, i + per));
  }
  return out.slice(0, max);
}

// Word timestamps → lines (a new line on a pause over 0.8 s, a sentence end, or every 9 words).
export function wordLines(words) {
  const w = (words || []).filter((x) => String(x.word || '').trim());
  const lines = []; let cur = [];
  w.forEach((x, i) => {
    cur.push(x);
    const nx = w[i + 1];
    if (!nx || nx.start_ms - x.end_ms > 800 || /[.!?…]$/.test(String(x.word).trim()) || cur.length >= 9) { lines.push(cur); cur = []; }
  });
  return lines;
}

// When each lyric line is sung, in seconds → { lines: [{ t, text, words?: [{ t, text }] }], exact }.
// Best source first: word times, then a synced .lrc, then the plain lyrics spread evenly over the
// song (exact: false — the window says the timing is a guess).
export function timedLines({ words, lrc, lyrics, durSec }) {
  const wl = wordLines(words);
  if (wl.length) return { exact: true, byWord: true, lines: wl.map((l) => ({ t: l[0].start_ms / 1000, text: l.map((x) => String(x.word).trim()).join(' '), words: l.map((x) => ({ t: x.start_ms / 1000, text: String(x.word).trim() })) })) };
  const synced = [];
  for (const line of String(lrc || '').split('\n')) {
    const m = /^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/.exec(line.trim());
    if (m && m[3].trim()) synced.push({ t: +m[1] * 60 + +m[2], text: m[3].trim() });
  }
  if (synced.length) return { exact: true, lines: synced };
  const plain = stanzas(lyrics, 1, 400).map((s) => s[0]);
  const d = Math.max(1, durSec || 0);
  // ponytail: evenly spread, with a short lead-in. A real fit needs the word times a new take brings.
  return { exact: false, lines: plain.map((text, i) => ({ t: d * 0.04 + (i * d * 0.92) / plain.length, text })) };
}

// The line being sung at `t` (index, or -1 before the first).
export function lineAt(lines, t) { let k = -1; for (let i = 0; i < lines.length && lines[i].t <= t; i++) k = i; return k; }

// Greedy word wrap. `measure(text)` gives a width; one over-long word is split by character.
export function wrap(measure, text, maxW) {
  const out = []; let cur = '';
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    while (measure(word) > maxW && word.length > 1) {
      let n = word.length - 1; while (n > 1 && measure(word.slice(0, n)) > maxW) n--;
      if (cur) { out.push(cur); cur = ''; }
      out.push(word.slice(0, n)); word = word.slice(n);
    }
    const next = cur ? `${cur} ${word}` : word;
    if (cur && measure(next) > maxW) { out.push(cur); cur = word; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

// Loudness outline: the peak of every 1/hz second, scaled so the loudest is 1.
export function envelope(channels, rate, hz = 50) {
  const step = Math.max(1, Math.round(rate / hz)), n = Math.ceil((channels[0]?.length || 0) / step), env = new Float32Array(n);
  let top = 0;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (const ch of channels) for (let j = i * step, e = Math.min(ch.length, j + step); j < e; j += 8) { const v = Math.abs(ch[j]); if (v > m) m = v; } // every 8th sample is plenty for a picture
    env[i] = m; if (m > top) top = m;
  }
  if (top > 0) for (let i = 0; i < n; i++) env[i] /= top;
  return env;
}

// ---- drawing ----
// A scene: { kind: 'cover' | 'card' | 'audiogram' | 'lyrics' | 'loop', img, title, artist, colors: { bg, accent, text },
//   font, card: [lines], timed: { lines, byWord }, env, envHz, from (s into the song), sec (length) }

const RTL = /[\u0590-\u08FF\uFB1D-\uFEFC]/;

function fill(ctx, img, W, H, zoom = 1) { // cover the whole frame, centre kept
  const s = Math.max(W / img.width, H / img.height) * zoom, w = img.width * s, h = img.height * s;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}

function backdrop(ctx, W, H, s, dark = 0.55) {
  if (s.img) {
    ctx.save(); ctx.filter = `blur(${Math.round(W / 28)}px)`; fill(ctx, s.img, W, H, 1.2); ctx.restore(); // no ctx.filter (Safari): the picture shows unblurred under the shade
    ctx.fillStyle = `rgba(0,0,0,${dark})`; ctx.fillRect(0, 0, W, H);
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, s.colors.bg); g.addColorStop(1, s.colors.accent);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, 0, W, H);
  }
}

function picture(ctx, s, x, y, size) { // the cover as a rounded square (or a plain tile with a note)
  const r = size * 0.05;
  ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, size, size, r); ctx.clip();
  if (s.img) { const k = Math.max(size / s.img.width, size / s.img.height); ctx.drawImage(s.img, x + (size - s.img.width * k) / 2, y + (size - s.img.height * k) / 2, s.img.width * k, s.img.height * k); }
  else { ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(x, y, size, size); ctx.fillStyle = '#fff'; ctx.font = `${size * 0.4}px ${s.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('♪', x + size / 2, y + size / 2); }
  ctx.restore();
}

const font = (ctx, s, px, weight = 400) => { ctx.font = `${weight} ${Math.round(px)}px ${s.font}`; };

// Centred, wrapped text block. Returns the y just under it.
function block(ctx, s, lines, cx, y, maxW, px, { weight = 600, color = '#fff', lineH = 1.25 } = {}) {
  font(ctx, s, px, weight); ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const raw of lines) for (const l of wrap((x) => ctx.measureText(x).width, raw, maxW)) { ctx.fillText(l, cx, y); y += px * lineH; }
  return y;
}
// Largest size (from `px` down) at which the block is no taller than maxH.
function fitPx(ctx, s, lines, maxW, maxH, px, weight = 600) {
  for (; px > 14; px *= 0.92) {
    font(ctx, s, px, weight);
    const n = lines.reduce((a, raw) => a + wrap((x) => ctx.measureText(x).width, raw, maxW).length, 0);
    if (n * px * 1.25 <= maxH) break;
  }
  return px;
}

function names(ctx, s, cx, y, maxW, px) {
  y = block(ctx, s, [s.title], cx, y, maxW, px, { weight: 700 });
  if (s.artist) y = block(ctx, s, [s.artist], cx, y + px * 0.15, maxW, px * 0.6, { weight: 400, color: 'rgba(255,255,255,.75)' });
  return y;
}

// A scrolling outline of the sound, the moment being played in the middle.
function bars(ctx, s, x, y, w, h, t) {
  const n = 48, gap = w / n, at = Math.floor((s.from + t) * s.envHz);
  for (let i = 0; i < n; i++) {
    const v = s.env?.[at + i - n / 2] || 0, bh = Math.max(h * 0.04, v * h);
    ctx.fillStyle = i < n / 2 ? s.colors.accent : 'rgba(255,255,255,.55)';
    ctx.beginPath(); ctx.roundRect(x + i * gap + gap * 0.2, y + (h - bh) / 2, gap * 0.6, bh, gap * 0.3); ctx.fill();
  }
}

// The line being sung, large; the next one, dim. With word times, words not yet sung stay dim.
function sung(ctx, s, cx, y, maxW, maxH, t, base) {
  const { lines, byWord } = s.timed, now = s.from + t, k = lineAt(lines, now);
  const cur = lines[k], next = lines[k + 1];
  if (!cur) { if (next) block(ctx, s, [next.text], cx, y + maxH * 0.3, maxW, base * 0.7, { weight: 400, color: 'rgba(255,255,255,.45)' }); return; }
  const px = fitPx(ctx, s, [cur.text], maxW, maxH * 0.6, base, 700);
  y += maxH * 0.12;
  // ponytail: word-by-word colouring is left-to-right only; right-to-left lines light up whole.
  if (byWord && cur.words && !RTL.test(cur.text)) {
    font(ctx, s, px, 700); ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    const sp = ctx.measureText(' ').width; let i = 0;
    for (const l of wrap((x) => ctx.measureText(x).width, cur.text, maxW)) {
      let x = cx - ctx.measureText(l).width / 2;
      for (const word of l.split(' ')) { ctx.fillStyle = (cur.words[i]?.t ?? 0) <= now ? '#fff' : 'rgba(255,255,255,.4)'; ctx.fillText(word, x, y); x += ctx.measureText(word).width + sp; i++; }
      y += px * 1.25;
    }
  } else y = block(ctx, s, [cur.text], cx, y, maxW, px, { weight: 700 });
  if (next) block(ctx, s, [next.text], cx, y + px * 0.5, maxW, px * 0.6, { weight: 400, color: 'rgba(255,255,255,.45)' });
}

export function draw(ctx, W, H, s, t = 0) {
  ctx.save(); ctx.clearRect(0, 0, W, H);
  const u = Math.min(W, H), wide = W > H;
  if (s.kind === 'loop') { // a slow breath in and out that ends where it began
    if (s.img) fill(ctx, s.img, W, H, 1.04 + 0.04 * Math.sin((2 * Math.PI * t) / s.sec - Math.PI / 2)); else backdrop(ctx, W, H, s);
  } else if (s.kind === 'cover') {
    backdrop(ctx, W, H, s, 0.35);
    if (s.img) { const size = u * (W === H ? 1 : 0.86); if (W === H) fill(ctx, s.img, W, H); else picture(ctx, s, (W - size) / 2, (H - size) / 2, size); }
    else names(ctx, s, W / 2, H * 0.4, W * 0.8, u * 0.09);
  } else if (s.kind === 'card') {
    backdrop(ctx, W, H, s, 0.68);
    const maxW = W * 0.8, maxH = H * 0.66, px = fitPx(ctx, s, s.card, maxW, maxH, u * 0.075);
    font(ctx, s, px, 600);
    const n = s.card.reduce((a, raw) => a + wrap((x) => ctx.measureText(x).width, raw, maxW).length, 0);
    block(ctx, s, s.card, W / 2, (H - n * px * 1.25) / 2 - H * 0.03, maxW, px);
    block(ctx, s, [s.artist ? `${s.title} — ${s.artist}` : s.title], W / 2, H * 0.9, maxW, u * 0.03, { weight: 400, color: 'rgba(255,255,255,.7)' });
  } else { // audiogram | lyrics
    backdrop(ctx, W, H, s);
    const lyr = s.kind === 'lyrics';
    const size = wide ? H * (lyr ? 0.42 : 0.6) : Math.min(W * (lyr ? 0.36 : 0.62), H * 0.38);
    const px = wide ? H * 0.5 - size / 2 - (lyr ? H * 0.1 : 0) : H * (lyr ? 0.07 : 0.12), x = wide ? W * 0.07 : (W - size) / 2;
    picture(ctx, s, x, px, size);
    // text column: beside the cover when wide, under it otherwise
    const cx = wide ? x + size + (W - x - size) / 2 : W / 2, colW = wide ? (W - x - size) * 0.82 : W * 0.84;
    if (lyr) {
      const top = wide ? H * 0.16 : px + size + u * 0.05;
      if (wide) names(ctx, s, x + size / 2, px + size + u * 0.03, size * 1.3, u * 0.04); else names(ctx, s, W / 2, top, colW, u * 0.045);
      const y = wide ? top : top + u * 0.16;
      sung(ctx, s, cx, y, colW, (wide ? H * 0.84 : H * 0.94) - y, t, u * 0.085);
    } else {
      const y = names(ctx, s, cx, wide ? H * 0.3 : px + size + u * 0.06, colW, u * 0.065);
      bars(ctx, s, cx - colW / 2, y + u * 0.05, colW, u * 0.16, t);
    }
    // how far through the clip
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fillRect(0, H - u * 0.012, W, u * 0.012);
    ctx.fillStyle = s.colors.accent; ctx.fillRect(document.documentElement.dir === 'rtl' ? W * (1 - t / s.sec) : 0, H - u * 0.012, W * Math.min(1, t / s.sec), u * 0.012);
  }
  ctx.restore();
}
