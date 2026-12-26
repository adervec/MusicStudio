// Pure catalog logic for the cloud sync channel (appFont.cloud.syncDoc, house standard 30). Two files:
//   catalog  — each desktop publishes what its library holds + what's on the phone; every album row
//              carries the device it came from and each device owns only its own rows, so a second
//              desktop never wipes the first one's albums (and a deletion needs no tombstone)
//   requests — the phone's wishes, one record per album { id, want, updatedAt }: merged record by
//              record, so two phones ticking different albums both count; the newest tick wins
// The desktop applies the wanted set by publishing/removing in its local publish folder; the phone
// sees the result on the next catalog it downloads.
import { albumFolderPath } from '../album/skeleton.js';

export const CATALOG_VERSION = 1;

// Trim a project to what a phone needs to browse it: description, metadata, and the tracklist with
// prompts. Audio never travels this channel — only text.
function albumEntry(p, groups, syncMap) {
  const tracks = p.tracks || [];
  const ready = tracks.filter((tk) => tk.clipId);
  return {
    id: p.id,
    title: p.title || 'Untitled',
    path: albumFolderPath(p, groups),
    artist: p.artist || '',
    description: p.description || '',
    meta: p.meta || {},
    updatedAt: p.updatedAt || 0,
    trackCount: tracks.length,
    readyCount: ready.length,
    ms: ready.reduce((s, tk) => s + (tk.durationMs || 0), 0),
    onDevice: !!syncMap?.[p.id]?.on,
    syncedAt: syncMap?.[p.id]?.at || 0,
    tracks: tracks.map((tk) => ({
      title: tk.title || '', type: tk.type || 'music', ready: !!tk.clipId,
      ms: tk.durationMs || 0, prompt: tk.prompt || tk.text || '', fav: !!tk.fav, url: tk.sourceUrl || '',
    })),
  };
}

const byPath = (a, b) => a.path.localeCompare(b.path);
// updatedAt comes from the library itself (not the clock), so an unchanged library is an unchanged
// document and syncDoc writes nothing.
export function buildCatalog(projects, groups, syncMap, { device = '', appliedAt = 0, publishName = '' } = {}, now = null) {
  const albums = (projects || []).map((p) => ({ ...albumEntry(p, groups || [], syncMap), device })).sort(byPath);
  return {
    v: CATALOG_VERSION, updatedAt: now ?? Math.max(appliedAt || 0, ...albums.map((a) => a.updatedAt || 0)), device, publishName, appliedAt,
    groups: (groups || []).map((g) => ({ id: g.id, name: g.name, parentId: g.parentId || null, device })),
    albums,
  };
}

// This device's rows (albums and groups) replace its old ones, also those under the name it last published
// as (`was`); other devices' rows are kept.
// ponytail: devices are told apart by their name (Settings → Device name); two desktops both left as
// "Desktop" still share rows. A random per-device id if that ever bites.
export function mergeCatalog(local, remote, was = local?.device) {
  if (!local) return remote;
  if (!Array.isArray(remote?.albums)) return local;
  const other = (r) => r && ![local.device, was].includes(r.device ?? remote.device), theirs = remote.albums.filter(other);
  const gids = new Set(local.groups.map((g) => g.id));
  return { ...local, groups: [...local.groups, ...(remote.groups || []).filter((g) => other(g) && !gids.has(g.id))], albums: [...local.albums, ...theirs].sort(byPath) };
}

// Requests v1 was { updatedAt, want: [ids] }; v2 adds one record per album. `want` and `updatedAt`
// stay as derived fields, so the desktop logic below reads both shapes.
function reqItems(r) {
  if (Array.isArray(r?.items)) return r.items.filter((i) => i && i.id != null);
  return Array.isArray(r?.want) ? r.want.map((id) => ({ id, want: true, updatedAt: r.updatedAt || 0 })) : [];
}
function reqDoc(items, from) {
  return { v: 2, from, updatedAt: Math.max(0, ...items.map((i) => i.updatedAt || 0)), want: items.filter((i) => i.want).map((i) => i.id), items };
}
// Phone → desktop: `wantIds` is the FULL desired set over `ids` (every album the phone can see); only
// albums whose wish changed get a new time, so an untouched album never overrides another phone.
export function buildRequests(wantIds, { from = '', prev = null, ids = [] } = {}, now = Date.now()) {
  const want = new Set(wantIds), old = new Map(reqItems(prev).map((i) => [i.id, i]));
  const all = new Set([...ids, ...old.keys(), ...want]);
  return reqDoc([...all].map((id) => { const o = old.get(id), w = want.has(id); return o && !!o.want === w ? o : { id, want: w, updatedAt: now }; }), from);
}
// merge: appFont.cloud.mergeRecords (latest change per record wins).
export function mergeRequests(local, remote, merge) {
  if (!local) return remote; if (!remote) return local;
  return reqDoc(merge(reqItems(local), reqItems(remote)), local.from || remote.from || '');
}

// Desktop: is there a request set we haven't applied yet? (undefined/absent file → nothing to do.)
export function requestsPending(requests, appliedAt = 0) {
  return !!requests && Array.isArray(requests.want) && (requests.updatedAt || 0) > (appliedAt || 0);
}

// Phone: what the desktop still has to do — drives the ⏳ badges. Albums with no audio can't be
// published, so wanting one is not "pending", it's just impossible until the desktop generates it.
export function pendingChanges(catalog, wantIds) {
  const want = new Set(wantIds || []);
  const out = [];
  for (const a of catalog?.albums || []) {
    if (want.has(a.id) && !a.onDevice) out.push({ id: a.id, title: a.title, action: a.readyCount ? 'add' : 'blocked' });
    else if (!want.has(a.id) && a.onDevice) out.push({ id: a.id, title: a.title, action: 'remove' });
  }
  return out;
}

// Phone: the checkbox state to start from — the last request set if it's newer than the catalog the
// desktop published, otherwise what's actually on the device.
export function initialWant(catalog, requests) {
  if (requests && Array.isArray(requests.want) && (requests.updatedAt || 0) > (catalog?.appliedAt || 0)) return new Set(requests.want);
  return new Set((catalog?.albums || []).filter((a) => a.onDevice).map((a) => a.id));
}
