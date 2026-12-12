// The library as a tree, and the rules that keep it mirrored on disk: unique folder names among
// siblings, natural name order, the visible rows of the sidebar, list reordering, the address-bar
// routes, and which clips/files a track owns. Pure — no db, no browser; see ../audio/wav.test.mjs.
import { sanitizeFilename } from '../audio/wav.js';

// What two items inside one folder must not share: the folder name as Windows sees it (it ignores
// case and trailing dots/spaces).
export const folderKey = (name) => sanitizeFilename(name).toLowerCase().replace(/[. ]+$/, '');

// `name`, or "name 2", "name 3"… — the first that no sibling folder (`taken` names) already uses.
// 'attachments' is always taken: a group keeps its own attachments in a folder of that name.
export function uniqueName(name, taken = [], fallback = 'Album') {
  const base = String(name || '').trim() || String(fallback || '').trim() || 'Album';
  const used = new Set([...taken].map(folderKey)); used.add('attachments');
  if (!used.has(folderKey(base))) return base;
  const stem = base.slice(0, 60).trim(); // leave room: folder names are cut at 70 characters
  for (let n = 2; ; n++) { const c = `${stem} ${n}`; if (!used.has(folderKey(c))) return c; }
}

// Names of the folders inside group `parentId` (its sub-groups and albums), without item `skipId`.
export function siblingNames(parentId, groups = [], projects = [], skipId = null) {
  const pid = parentId || null, out = [];
  for (const g of groups) if ((g.parentId || null) === pid && g.id !== skipId) out.push(g.name || 'Group');
  for (const p of projects) if ((p.parentId || null) === pid && p.id !== skipId) out.push(p.title || 'Album');
  return out;
}

// Natural, case-insensitive order in the reader's language: "Track 2" before "Track 10".
let coll = null;
export function byName(a, b) {
  if (!coll) coll = new Intl.Collator((typeof window !== 'undefined' && window.appFont?.locale?.()) || undefined, { numeric: true, sensitivity: 'base' });
  return coll.compare(a || '', b || '');
}

// The sidebar's visible rows, top to bottom: every group (sub-groups first, then its albums, both by
// name) and, under each OPEN group, its children. → [{ kind: 'group' | 'album', id, depth, item, open }].
// `keep(album)` filters albums. A group whose parent is missing shows at the top level.
export function treeRows(groups = [], projects = [], expanded = new Set(), keep = () => true) {
  const ids = new Set(groups.map((g) => g.id)), kids = new Map();
  const slot = (pid) => { let s = kids.get(pid); if (!s) kids.set(pid, (s = { groups: [], albums: [] })); return s; };
  for (const g of groups) slot(ids.has(g.parentId) ? g.parentId : null).groups.push(g);
  for (const p of projects) if (keep(p)) slot(ids.has(p.parentId) ? p.parentId : null).albums.push(p);
  const out = [], seen = new Set();
  const walk = (pid, depth) => {
    const s = kids.get(pid); if (!s) return;
    for (const g of [...s.groups].sort((a, b) => byName(a.name, b.name))) {
      if (seen.has(g.id)) continue; seen.add(g.id);
      const open = expanded.has(g.id);
      out.push({ kind: 'group', id: g.id, depth, item: g, open });
      if (open) walk(g.id, depth + 1);
    }
    for (const a of [...s.albums].sort((x, y) => byName(x.title, y.title))) out.push({ kind: 'album', id: a.id, depth, item: a });
  };
  walk(null, 0);
  return out;
}

// Albums a sidebar search finds: by album title, artist, or a track title. → Map(albumId → matching tracks).
export function searchAlbums(projects = [], q = '') {
  const s = String(q).trim().toLowerCase(), out = new Map();
  if (!s) return out;
  for (const p of projects) {
    const n = (p.tracks || []).filter((tk) => (tk.title || '').toLowerCase().includes(s)).length;
    if (n || (p.title || '').toLowerCase().includes(s) || (p.artist || '').toLowerCase().includes(s)) out.set(p.id, n);
  }
  return out;
}

// Reorder: the items with `ids` (keeping their own order) move to sit before `beforeId` (null = the end).
export function moveItems(list, ids, beforeId = null) {
  const set = new Set(ids);
  if (beforeId != null && set.has(beforeId)) { // dropped on one of the moved items: aim at the next one that stays
    const next = list.slice(list.findIndex((x) => x.id === beforeId)).find((x) => !set.has(x.id));
    beforeId = next ? next.id : null;
  }
  const moving = list.filter((x) => set.has(x.id)), rest = list.filter((x) => !set.has(x.id));
  let at = beforeId == null ? rest.length : rest.findIndex((x) => x.id === beforeId);
  if (at < 0) at = rest.length;
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

// Address-bar routes, so Back/Forward and reload work: #/album/<id>, #/group/<id>, #/playlist/<id>,
// #/library, #/cloud. Anything else is the start screen. The id is only ever looked up, never shown as markup.
const VIEWS = ['album', 'group', 'playlist', 'library', 'cloud'];
export function parseRoute(hash) {
  const home = { view: 'home', id: null };
  const m = /^#\/([a-z]+)(?:\/([^/?#]+))?$/.exec(String(hash || ''));
  if (!m || !VIEWS.includes(m[1])) return home;
  let id = null;
  try { id = m[2] ? decodeURIComponent(m[2]) : null; } catch { return home; }
  const needsId = m[1] !== 'library' && m[1] !== 'cloud';
  if (needsId ? !id : !!id) return home;
  return { view: m[1], id };
}
export const routeHash = (view, id = null) => (VIEWS.includes(view) ? `#/${view}${id ? '/' + encodeURIComponent(id) : ''}` : '#/');

// Every clip a track points at (the audio in use, its other takes, its stems), and a whole album's.
export const trackClipIds = (tk) => [tk?.clipId, ...(tk?.takes || []).map((k) => k.clipId), ...(tk?.stems || []).map((s) => s.clipId)].filter(Boolean);
export const albumClipIds = (p) => [p?.cover?.id, ...(p?.tracks || []).flatMap(trackClipIds)].filter(Boolean);

// The files in the album folder that the APP wrote for a track — the ones deleting the track may
// remove. App-written audio is named "<title>_<last 5 of its clip id>.<ext>" (lyrics beside it as
// .lrc; stems under stems/). A file the reader put there by hand never matches, so it is never deleted.
export function trackOwnFiles(tk) {
  const out = [];
  const own = (file, clipId) => !!file && !!clipId && file.replace(/\.[^.]+$/, '').endsWith('_' + String(clipId).slice(-5));
  for (const x of [tk, ...(tk?.takes || [])]) if (own(x?.backupFile, x?.clipId)) out.push(x.backupFile, x.backupFile.replace(/\.[^.]+$/, '.lrc'));
  for (const s of tk?.stems || []) if (s.file) out.push(s.file);
  return out;
}

// Undo of a delete: put the `gone` items back into `list`, each right after the nearest earlier item
// (by the original `order` of ids) that is still there — whatever was added or reordered meanwhile.
export function restoreItems(list, gone, order) {
  const out = [...list];
  for (const it of gone) {
    if (out.some((x) => x.id === it.id)) continue;
    let at = 0;
    for (let i = order.indexOf(it.id) - 1; i >= 0; i--) { const j = out.findIndex((x) => x.id === order[i]); if (j >= 0) { at = j + 1; break; } }
    out.splice(at, 0, it);
  }
  return out;
}

// Every file in the album folder a track refers to: its audio and its takes' (with their lyrics), its
// stems, and a file it was linked to or imported from. Deleting another track must leave all of these.
export function trackFiles(tk) {
  const out = [];
  for (const x of [tk, ...(tk?.takes || [])]) for (const f of [x?.backupFile, x?.importFile]) if (f) out.push(f, f.replace(/\.[^.]+$/, '.lrc'));
  for (const s of tk?.stems || []) if (s.file) out.push(s.file);
  return out;
}
