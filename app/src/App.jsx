import { createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { uid, listProjects, getProject, saveProject, deleteProject, listGroups, saveGroup, deleteGroup, listPlaylists, savePlaylist, deletePlaylist, putAttachment, getAttachment, deleteAttachment, getClip, putClip, deleteClip, getSetting, setSetting, loadApiKey, setKey, getKeys, getUsage, getBackupDir, setBackupDir, clearBackupDir, getPublishDir, setPublishDir, clearPublishDir, exportAllData, importAllData } from './state/db.js';
import { listVoices, listTtsModels, TTS_MODELS, newTrackModel, getSubscription, tts, musicModelFor } from './api/elevenlabs.js';
import GenQueue from './components/GenQueue.jsx';
import ConfirmSpend from './components/ConfirmSpend.jsx';
import { composeBody, composeDetailed, lrcFromWords, toChunks, planMs, uploadSong, inpaintPlan, draftPlan, separateStems, soundEffect, videoToMusic, SFX_MODELS, listFinetunes, createFinetune } from './api/music.js';
import FromSong from './components/FromSong.jsx';
import FromVideo from './components/FromVideo.jsx';
import { qcMetrics, qcGrade } from './audio/qc.js';
import { decodeBlob } from './audio/wav.js';
import { takeToRep, repAsTake, estimateJobs } from './album/takes.js';
import { audioFile } from './audio/sniff.js';
import { applyChanges } from './album/director.js';
import { songVendor } from './api/vendors.js';
import { falWaiting } from './api/fal.js';
import { monthSpend, fmtUsd } from './state/pricing.js';
import { buildTaste } from './album/taste.js';
import PlayerBar from './components/PlayerBar.jsx';
import { pickBackupDir, ensureWritable, writeToDir, readTextFrom, readBlobFrom, listFiles, removeFromDir, ensureDir, moveDir, removeDir, listAlbumDirs, scanAlbums, looksLikeAppFolder, download, pickFile, canWriteQuietly, setPickerStart, dirAt } from './backup/fs.js';
import { publishAlbum, publishState, publishTargets, masterTargets, coverPicture, retagBlob, renderTrackFile } from './backup/publish.js';
import { planSync } from './backup/sync.js';
import { sanitizeFilename, clipDurationMs } from './audio/wav.js';
import { applyTheme } from './state/themes.js';
import { poolColor, poolTitle } from './state/pricing.js';
import { buildAlbumJson, rootAgentMarkdown, mergeSkeleton, albumFolderPath, groupFolderPath, planImport, planRefresh, trackKey, isGap } from './album/skeleton.js';
import Editor from './components/Editor.jsx';
import Sidebar from './components/Sidebar.jsx';
import Settings from './components/Settings.jsx';
import Dashboard from './components/Dashboard.jsx';
import Export from './components/Export.jsx';
import PostKit from './components/PostKit.jsx';
import Metadata from './components/Metadata.jsx';
import Attachments from './components/Attachments.jsx';
import Import from './components/Import.jsx';
import Cowork from './components/Cowork.jsx';
import GroupView from './components/GroupView.jsx';
import PlaylistView from './components/PlaylistView.jsx';
import BuildAlbum from './components/BuildAlbum.jsx';
import Reorganize from './components/Reorganize.jsx';
import Library from './components/Library.jsx';
import { ensureGroupPath, pairItems, descendantIds } from './album/library.js';
import DeviceSync from './components/DeviceSync.jsx';
import CloudLibrary from './components/CloudLibrary.jsx';
import { driveConnect, driveDisconnect, driveProfile, driveDownloadJson, driveStat, driveSync, mergeRecords, cloudAvailable, CATALOG_FILE, REQUEST_FILE } from './cloud/drive.js';
import { buildCatalog, buildRequests, requestsPending, mergeCatalog, mergeRequests } from './cloud/catalog.js';
import { t, fmtDateTime } from './i18n.js';
import { ask, toast, openMenu, UiHost } from './ui.jsx';
import Dialog from './components/Dialog.jsx';
import { uniqueName, siblingNames, parseRoute, routeHash, trackClipIds, albumClipIds, trackOwnFiles, trackFiles, restoreItems } from './album/tree.js';

// Same JSON, whatever the spacing? (album.json as we wrote it vs. as it now is on disk)
const sameJson = (a, b) => { try { return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b)); } catch { return false; } };
const APP_TITLE = typeof document !== 'undefined' ? document.title : 'Music Studio';
const DEFAULT_PREFS = { confirmSpend: true, takes: 1, phoneticNames: false, c2pa: false, folderHelper: false, musicModel: 'latest', ttsModel: 'eleven_multilingual_v2', defaultVoiceId: '', defaultLengthSec: 60, gapMs: 800, backupPath: '', deviceName: '' };
const EXT = { 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'webm' };
const extOf = (mime, fileName) => (fileName?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()) || EXT[mime] || 'bin'; // never call unknown bytes .mp3

export default function App() {
  const [projects, setProjects] = useState([]);
  const [groups, setGroups] = useState([]);
  const [active, setActive] = useState(null);
  const [groupViewId, setGroupViewId] = useState(null); // a group selected for its read-only overview
  const [playlists, setPlaylists] = useState([]);
  const [playlistId, setPlaylistId] = useState(null);
  const activeRef = useRef(null);
  const [expanded, setExpanded] = useState(new Set());
  const [apiKey, setApiKey] = useState('');
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const [voices, setVoices] = useState([]);
  const [ttsModels, setTtsModels] = useState(TTS_MODELS);
  // ElevenLabs credit pool for the 💲 Spend bar: on key change, shortly after every generation, and every 10 min.
  const [credits, setCredits] = useState(null);
  const [finetunes, setFinetunes] = useState([]); // the account's music finetunes (Settings → Finetunes)
  const loadFinetunes = useCallback(() => (apiKey ? listFinetunes(apiKey).then(setFinetunes).catch(() => {}) : null), [apiKey]);
  useEffect(() => { loadFinetunes(); }, [loadFinetunes]);
  useEffect(() => { // poll while one is training
    if (!finetunes.some((f) => f.status === 'pending' || f.status === 'in_progress')) return;
    const iv = setInterval(loadFinetunes, 60000); return () => clearInterval(iv);
  }, [finetunes, loadFinetunes]);
  async function makeFinetune({ name, genre, source }) {
    const pool = projects.flatMap((p) => (p.tracks || []).filter((tk) => tk.clipId && (source === 'rated4' ? (tk.rating || 0) >= 4 : source === 'fav' ? tk.fav : p.id === source)));
    if (!pool.length) return toast(t('No songs with audio match that choice'));
    const files = [];
    for (const tk of pool.slice(0, 50)) { const b = await getClip(tk.clipId); if (b) files.push({ blob: b, name: tk.backupFile || `${sanitizeFilename(tk.title || 'track')}.mp3` }); }
    try { await createFinetune({ name: name.trim(), genre: genre.trim(), files, model: musicModelFor({}) }, apiKey); toast(t('🎓 Finetune “{name}” started with {count} songs', { name: name, count: files.length })); loadFinetunes(); }
    catch (e) { toast(t('Finetune failed: {error}', { error: e.message || e }), 'error'); }
  }
  useEffect(() => {
    if (!apiKey) { setCredits(null); return; }
    let tk = null;
    const load = () => getSubscription(apiKey).then(setCredits).catch(() => {});
    const soon = () => { clearTimeout(tk); tk = setTimeout(load, 2000); };
    load();
    const iv = setInterval(load, 600000);
    window.addEventListener('musicstudio:spent', soon);
    return () => { clearTimeout(tk); clearInterval(iv); window.removeEventListener('musicstudio:spent', soon); };
  }, [apiKey]);
  const [dir, setDir] = useState(null);
  const [pubDir, setPubDir] = useState(null); // publish destination (e.g. phone-synced drive)
  const [syncMap, setSyncMap] = useState({}); // projectId → { on, at } — what lives on the device
  const [syncBusy, setSyncBusy] = useState('');
  const [drive, setDrive] = useState(false);      // Drive channel connected this session
  const [catalog, setCatalog] = useState(null);   // library published by the desktop master
  const [requests, setRequests] = useState(null); // sync request published by a phone
  const [cloudBusy, setCloudBusy] = useState('');
  const [showCloud, setShowCloud] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [wizBusy, setWizBusy] = useState('');
  const [modal, setModal] = useState(null);
  // the corner avatar (font.js <app-account>) opens Settings, where Drive sync lives
  useEffect(() => { const open = () => setModal('settings'); document.addEventListener('app-account-click', open); return () => document.removeEventListener('app-account-click', open); }, []); // 'settings' | 'dashboard' | 'export' | 'metadata' | 'attachments' | 'cowork'
  const [sidebarW, setSidebarW] = useState(240);
  const [watch, setWatch] = useState(true);        // auto-reload album.json on external edits
  const [allOpen, setAllOpen] = useState(false);    // editor: every track shown in full (remembered)
  const [edNav, setEdNav] = useState(null);         // { id, track, rename } — what the editor shows first after a navigation
  const [ignored, setIgnored] = useState([]);       // root folder names to skip when discovering albums
  // album.json bookkeeping, per album: the text the app last wrote or took in (a file still equal to it
  // was changed by no one else), the last few texts the app wrote itself (so its own write is never
  // taken for an outside edit, even while a newer one is still landing), and how many folder moves are
  // under way (nothing is written into a folder that is moving).
  const known = useRef(new Map()), ownWrites = useRef([]), moving = useRef(0);
  const isOurs = (text) => ownWrites.current.some((x) => sameJson(x, text));
  const noteWrite = (id, text) => { known.current.set(id, text); ownWrites.current = [...ownWrites.current.slice(-11), text]; };
  const importRef = useRef(null);                   // latest importFromFolder, for the periodic scan

  // The lists are state (for rendering) and refs (for code that runs between renders and must see
  // the newest list); the two are always set together.
  const groupsRef = useRef([]), projectsRef = useRef([]);
  const setProjectsNow = useCallback((list) => { projectsRef.current = list; setProjects(list); }, []);
  const setGroupsNow = useCallback((list) => { groupsRef.current = list; setGroups(list); }, []);
  const refreshProjects = useCallback(() => listProjects().then(setProjectsNow), [setProjectsNow]);
  const refreshGroups = useCallback(() => listGroups().then(setGroupsNow), [setGroupsNow]);
  // One album changed: swap it into the list in memory — no reload of the whole library.
  const putLocal = useCallback((p) => setProjectsNow(projectsRef.current.some((x) => x.id === p.id) ? projectsRef.current.map((x) => (x.id === p.id ? p : x)) : [p, ...projectsRef.current]), [setProjectsNow]);
  const refreshPlaylists = useCallback(() => listPlaylists().then(setPlaylists), []);
  useEffect(() => { activeRef.current = active; }, [active]);

  // The on-disk path mirrors the group tree (see albumFolderPath); reads the live groups via ref.
  const albumPath = useCallback((p) => albumFolderPath(p, groupsRef.current), []);

  // Apply the active album's group theme (default when no album open). Set the group theme via a picker.
  useEffect(() => {
    const g = active ? groups.find((x) => x.id === active.parentId) : null;
    applyTheme(g?.theme);
  }, [active, groups]);
  async function setGroupTheme(themeKey) {
    const g = groups.find((x) => x.id === activeRef.current?.parentId); if (!g) return;
    await saveGroup({ ...g, theme: themeKey }); refreshGroups();
    applyTheme(themeKey);
  }

  // Every album must live in a group: move any orphan (legacy or discovered at the folder root) into
  // an "Ungrouped" group, on disk too. Reads the DB directly (called after loads/imports). One run at
  // a time — two overlapping runs would each make their own "Ungrouped".
  const grouping = useRef(Promise.resolve());
  function ensureGrouped(dh) { const run = grouping.current.then(() => groupOrphans(dh)); grouping.current = run.catch(() => {}); return run; }
  async function groupOrphans(dh) {
    const d = dh || dir;
    const [gs, ps] = await Promise.all([listGroups(), listProjects()]);
    const orphans = ps.filter((p) => !p.parentId);
    if (!orphans.length) return;
    const all = [...gs];
    let g = gs.find((x) => !x.parentId && x.name === 'Ungrouped');
    if (!g) { g = { id: uid('g_'), name: 'Ungrouped', parentId: null }; await saveGroup(g); all.push(g); if (d) { try { if (await ensureWritable(d)) await ensureDir(d, groupFolderPath(g, all)); } catch { /* */ } } }
    const taken = siblingNames(g.id, all, ps);
    for (const p of orphans) {
      const title = uniqueName(p.title, taken, 'Album'); taken.push(title); // never two albums in one folder
      const next = { ...p, parentId: g.id, title };
      await saveProject(next);
      if (d) { moving.current++; try { if (await ensureWritable(d)) await moveDir(d, albumFolderPath(p, gs), albumFolderPath(next, all)); } catch { /* */ } finally { moving.current--; } }
    }
  }

  const booted = useRef(false), ready = useRef(false), routeRef = useRef(null);
  useEffect(() => {
    if (booted.current) return; booted.current = true; // dev StrictMode runs effects twice: a second boot would import and group everything again
    (async () => {
      const [gs, ps] = await Promise.all([listGroups(), listProjects()]);
      setGroupsNow(gs); setProjectsNow(ps); refreshPlaylists();
      setExpanded(new Set(await getSetting('sidebarExpanded', [])));
      setAllOpen(!!(await getSetting('editorAllOpen', false)));
      const k = await loadApiKey();
      setApiKey(k);
      const savedPrefs = { ...DEFAULT_PREFS, ...(await getSetting('prefs', {})) };
      if (!(await getSetting('musicLatestMigrated', false))) { // one-time: a saved v1/v2 default was never a real choice
        savedPrefs.musicModel = 'latest'; await setSetting('prefs', savedPrefs); await setSetting('musicLatestMigrated', true);
      }
      setPrefs(savedPrefs);
      const lost = await getSetting('inFlight', null);
      if (lost) { await setSetting('inFlight', null); toast(t('"{title}" was being made by {vendor} when the app closed. It may have been charged: check your {vendor} history before making it again.', { title: lost.title, vendor: lost.vendor }), 'error'); }
      const v1 = ps.reduce((n, p) => n + (p.tracks || []).filter((tk) => tk.type === 'music' && !tk.clipId && tk.modelPinned && tk.model === 'music_v1').length, 0) + (savedPrefs.musicModel === 'music_v1' ? 1 : 0);
      if (v1) toast(t('ElevenLabs removes Music v1 on {date}. Songs still pinned to it will fail after that: switch them to Latest.', { date: fmtDate('2027-01-31T00:00:00') }), 'error');
      setSidebarW(await getSetting('sidebarW', 240));
      const ign = await getSetting('ignoredFolders', []);
      setIgnored(ign);
      const h = await getBackupDir();
      setDir(h);
      setPubDir(await getPublishDir());
      setSyncMap(await getSetting('deviceSync', {}));
      if (k) { listVoices(k).then(setVoices).catch(() => {}); listTtsModels(k).then((m) => m.length && setTtsModels(m)).catch(() => {}); }
      // Discover albums created on disk — dedupe against the lists we just loaded (state isn't set yet).
      if (h) await importFromFolder(true, { dir: h, ignored: ign, groups: gs, projects: ps });
      await ensureGrouped(h); // migrate any legacy ungrouped albums
      for (const p of await listProjects()) { // a reload drops the in-memory queue: un-stick its tracks
        if ((p.tracks || []).some((tk) => tk.status === 'queued' || tk.status === 'gen')) await saveProject({ ...p, tracks: p.tracks.map((tk) => (tk.status === 'queued' || tk.status === 'gen' ? { ...tk, status: tk.clipId ? 'ready' : 'idle' } : tk)) }, { keepTime: true });
      }
      await refreshGroups(); await refreshProjects();
      // Back where you were: the place in the address bar, else the one open last time.
      ready.current = true;
      const here = parseRoute(location.hash), last = here.view === 'home' ? parseRoute(await getSetting('lastRoute', '')) : here;
      if (here.view === 'home' && last.view !== 'home') history.replaceState(null, '', routeHash(last.view, last.id));
      routeRef.current?.(last, true);
      // Reconnect the Drive channel silently (an existing grant only — never a popup on boot).
      if (await getSetting('driveOn', false)) driveRef.current?.({ silent: true });
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll Drive for a phone's sync request. A metadata-only stat decides whether to pull, so the
  // steady state costs one tiny request a minute. The desktop (the one with a publish folder)
  // applies what it finds; a phone just refreshes the catalog it's showing.
  const driveRef = useRef(null); const cloudRef = useRef(null);
  useEffect(() => { driveRef.current = connectDrive; cloudRef.current = pullCloud; });
  useEffect(() => {
    if (!drive) return;
    let last = null, stop = false;
    const tick = async () => {
      try {
        const st = await driveStat(pubDir ? REQUEST_FILE : CATALOG_FILE);
        if (stop || st === last) return;
        const first = last === null; last = st;
        if (!first || pubDir) await cloudRef.current?.({ silent: true });
      } catch { /* offline / token expired — try again next tick */ }
    };
    tick();
    const iv = setInterval(tick, 60000);
    return () => { stop = true; clearInterval(iv); };
  }, [drive, pubDir]);

  // Change the open album: at once in memory (the editor and every list re-render from it) and as ONE
  // write to the database — not a reload of the whole library on every keystroke.
  const updateProject = useCallback((fn) => {
    const cur = activeRef.current; if (!cur) return;
    const next = { ...fn(cur), updatedAt: Date.now() };
    activeRef.current = next; setActive(next); putLocal(next);
    saveProject(next, { keepTime: true }).catch((e) => toast(t('Could not save the album: {error}', { error: e.message || e }), 'error'));
  }, [putLocal]);
  useEffect(() => { if (ready.current) setSetting('sidebarExpanded', [...expanded]).catch(() => {}); }, [expanded]);

  // Mirror a newly created clip to the backup folder; returns the written filename (or null).
  // `albumId` pins the album (by default the open one): a copy made while you switch albums lands in its own.
  const backupClip = useCallback(async (track, blob, albumId) => {
    if (!dir) return null;
    try {
      if (!(await ensureWritable(dir))) return null;
      const p = !albumId || activeRef.current?.id === albumId ? activeRef.current : projectsRef.current.find((x) => x.id === albumId);
      if (!p) return null;
      const name = `${sanitizeFilename(track.title)}_${(track.clipId || track.id).slice(-5)}.${extOf(blob.type, track.fileName)}`;
      await writeToDir(dir, `${albumPath(p)}/${name}`, blob);
      return name;
    } catch { return null; }
  }, [dir, albumPath]);

  // Expose the album contents (album.json) + agent instructions (AGENT.md) in the backup folder.
  const writeSkeleton = useCallback(async (proj, dh) => {
    const p = (proj && proj.id) ? proj : activeRef.current; // ignore an accidental event arg
    const d = dh || dir;
    if (!p || !d) return;
    try {
      if (!(await ensureWritable(d))) return;
      const jsonText = JSON.stringify(buildAlbumJson(p), null, 2);
      noteWrite(p.id, jsonText); // ours, before it lands: the watcher never takes it for an outside edit
      await writeToDir(d, `${albumPath(p)}/album.json`, new Blob([jsonText], { type: 'application/json' }));
      await writeToDir(d, `AGENT.md`, new Blob([rootAgentMarkdown()], { type: 'text/markdown' })); // one general file at the root
    } catch { /* best-effort */ }
  }, [dir, albumPath]);

  // Backfill: attach pre-existing audio to any track whose album.json carries an `importFile` (a file
  // already in the album folder — e.g. music made before this app). Reads it into the clip store so
  // the track is "ready", not a gap. Idempotent (skips tracks that already have a clip).
  async function backfillTracks(project, dh) {
    const d = dh || dir; if (!d || !project?.tracks?.some((tk) => !tk.clipId && (tk.importFile || tk.backupFile))) return project;
    const base = albumPath(project);
    const tracks = [];
    for (const tk of project.tracks) {
      const src = tk.importFile || tk.backupFile; // pre-existing audio, or an app-written file to recover
      if (tk.clipId || !src) { tracks.push(tk); continue; }
      try {
        const blob = await audioFile(await readBlobFrom(d, `${base}/${src}`));
        if (!blob) { tracks.push(tk.importFile ? { ...tk, error: t('{name} is not an audio file', { name: src }) } : tk); continue; }
        const clipId = uid('clip_'); await putClip(clipId, blob);
        tracks.push({ ...tk, clipId, durationMs: await clipDurationMs(blob), sizeBytes: blob.size, mime: blob.type, status: 'ready', backupFile: src });
      } catch { tracks.push(tk); } // referenced file missing — leave as a gap
    }
    return { ...project, tracks };
  }

  // Scan the active album's folder: re-attach audio for any gap tracks whose file exists (recovery),
  // and import any loose audio files in the folder that aren't tracked yet (as upload tracks).
  const AUDIO_RE = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm)$/i;
  async function scanAlbumFolder() {
    const p = activeRef.current; if (!p || !dir) return;
    try {
      if (!(await ensureWritable(dir))) return;
      const base = albumPath(p);
      const backfilled = await backfillTracks(p, dir); // attach referenced-but-missing audio
      const prevById = new Map((p.tracks || []).map((tk) => [tk.id, tk]));
      const recovered = (backfilled.tracks || []).filter((tk) => tk.clipId && !prevById.get(tk.id)?.clipId).length;
      const referenced = new Set();
      for (const tk of backfilled.tracks || []) { if (tk.backupFile) referenced.add(tk.backupFile); if (tk.importFile) referenced.add(tk.importFile); for (const k of tk.takes || []) if (k.backupFile) referenced.add(k.backupFile); for (const st of tk.stems || []) if (st.file) referenced.add(st.file); }
      const loose = (await listFiles(dir, base)).filter((name) => AUDIO_RE.test(name) && !referenced.has(name) && name !== p.cover?.file);
      // A loose file named like a gap track (e.g. "03 Neon Rain.mp3" ↔ "Neon Rain") is that track's audio.
      const gaps = (backfilled.tracks || []).filter((tk) => !tk.clipId);
      const matched = new Map(); // trackId → filename
      pairItems(gaps.map((tk) => ({ title: tk.title, prompt: '-' })), loose.map((name) => ({ name }))).slice(0, gaps.length)
        .forEach((r, i) => { if (r.file) matched.set(gaps[i].id, r.file.name); });
      const linked = []; let skipped = 0;
      for (const tk of backfilled.tracks || []) {
        const name = matched.get(tk.id);
        if (!name) { linked.push(tk); continue; }
        const blob = await audioFile(await readBlobFrom(dir, `${base}/${name}`));
        if (!blob) { skipped++; linked.push(tk); continue; }
        const clipId = uid('clip_'); await putClip(clipId, blob);
        linked.push({ ...tk, clipId, durationMs: await clipDurationMs(blob), sizeBytes: blob.size, mime: blob.type, status: 'ready', error: '', backupFile: name });
      }
      const taken = new Set(matched.values());
      const newTracks = [];
      for (const name of loose) {
        if (taken.has(name)) continue;
        const blob = await audioFile(await readBlobFrom(dir, `${base}/${name}`));
        if (!blob) { skipped++; continue; }
        const clipId = uid('clip_'); await putClip(clipId, blob);
        newTracks.push({ id: uid('t_'), type: 'upload', title: name.replace(/\.[^.]+$/, ''), fileName: name, backupFile: name, clipId, durationMs: await clipDurationMs(blob), sizeBytes: blob.size, mime: blob.type, status: 'ready', gain: 1 });
      }
      const final = { ...backfilled, tracks: [...linked, ...newTracks] };
      updateProject(() => final);
      writeSkeleton(final);
      toast(t.n('🔎 Scan: {recovered} recovered, {size} linked by title, {n} new file', '🔎 Scan: {recovered} recovered, {size} linked by title, {n} new files', newTracks.length, { recovered: recovered, size: matched.size }));
      if (skipped) toast(t.n('{n} file skipped: not audio, or too large', '{n} files skipped: not audio, or too large', skipped), 'error');
    } catch (e) { toast(t('Scan failed: {error}', { error: e.message || e }), 'error'); }
  }

  // Point a track at audio that already exists — a file in the album folder (used in place) or one
  // picked from disk (copied into the folder). Fixes a missing/wrong link without regenerating.
  async function listAlbumAudio() {
    const p = activeRef.current; if (!p || !dir || !(await ensureWritable(dir))) return [];
    const used = new Set((p.tracks || []).filter((tk) => tk.clipId).map((tk) => tk.backupFile).filter(Boolean));
    return (await listFiles(dir, albumPath(p))).filter((n) => AUDIO_RE.test(n)).map((name) => ({ name, used: used.has(name) }));
  }
  async function linkTrackFile(trackId, src) {
    const p = activeRef.current; const tk = p?.tracks?.find((x) => x.id === trackId); if (!tk) return;
    try {
      const inFolder = typeof src === 'string';
      const blob = inFolder ? await readBlobFrom(dir, `${albumPath(p)}/${src}`) : src;
      const clipId = uid('clip_'); await putClip(clipId, blob); // ponytail: the old clip (if any) is left in the store — it may be shared by a duplicate track
      const up = { clipId, durationMs: await clipDurationMs(blob), sizeBytes: blob.size, mime: blob.type, status: 'ready', error: '', backupFile: inFolder ? src : null, importFile: undefined };
      if (!inFolder) up.backupFile = await backupClip({ ...tk, ...up }, blob);
      updateProject((pp) => ({ ...pp, tracks: pp.tracks.map((x) => (x.id === trackId ? { ...x, ...up } : x)) }));
      writeSkeleton();
      toast(`📎 “${tk.title || 'Track'}” → ${inFolder ? src : src.name}`);
    } catch (e) { toast(t('Link failed: {error}', { error: e.message || e }), 'error'); }
  }

  const loadSkeleton = useCallback(async () => {
    const p = activeRef.current; if (!p || !dir) return;
    try {
      const text = await readTextFrom(dir, `${albumPath(p)}/album.json`);
      const merged = await backfillTracks(mergeSkeleton(p, JSON.parse(text)), dir);
      updateProject(() => merged);
      known.current.set(p.id, text);
    } catch (e) { toast(t('Could not load album.json from the folder: {error}', { error: e.message || e }), 'error'); }
  }, [dir, updateProject, albumPath]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watch the active album's album.json and live-reload when an external editor (e.g. a Claude Code
  // session) changes it. File System Access has no change events, so we poll the file's text every
  // few seconds and diff it against what we last wrote/loaded (self-writes are ignored). ponytail:
  // poll, not a watcher — the API offers no push; 2.5s is plenty for a hand-off workflow.
  function flashSynced() { toast(t('↻ Synced from folder')); }
  useEffect(() => {
    if (!dir || !active?.id || !watch) return;
    const id = active.id;
    let cancelled = false, baseline = null, looked = false;
    const tick = async () => {
      try {
        const p = activeRef.current; if (!p || p.id !== id) return;
        const file = await readBlobFrom(dir, `${albumPath(p)}/album.json`);
        const text = await file.text();
        if (cancelled || text === baseline) return;
        let json; try { json = JSON.parse(text); } catch { return; } // caught mid-save: look again next tick
        const first = !looked; looked = true; baseline = text;
        const k = known.current.get(id);
        if (isOurs(text) || (k != null && sameJson(text, k))) return; // the app's own write, or already taken in
        const cur = activeRef.current;
        // Changed by someone else. A change made while the album was closed (found on the first look) is
        // taken in only if it is newer than the app's last edit — otherwise the app's copy wins and is
        // written over it. Any change after that is someone editing the open album: always taken in.
        if (sameJson(text, JSON.stringify(buildAlbumJson(cur))) || (first && file.lastModified <= (cur.updatedAt || 0))) { known.current.set(id, text); return; }
        known.current.set(id, text);
        const merged = await backfillTracks(mergeSkeleton(cur, json), dir);
        if (cancelled || activeRef.current?.id !== id) return;
        updateProject(() => merged);
        flashSynced();
      } catch { /* not there (yet): nothing to take in */ }
    };
    tick();
    const iv = setInterval(tick, 2500);
    return () => { cancelled = true; clearInterval(iv); };
  }, [dir, active?.id, watch, updateProject, albumPath]);
  // …and the other way: about 1.5 s after the open album last changed its album.json is rewritten, so an
  // agent always starts from what the app holds; leaving the album writes it at once rather than
  // dropping the change. Only while watching is on, and only past syncAlbumJson's checks.
  useEffect(() => {
    if (!dir || !active || !watch) return;
    const id = active.id, tm = setTimeout(() => syncAlbumJson(id), 1500);
    return () => { clearTimeout(tm); if (activeRef.current?.id !== id) syncAlbumJson(id); };
  }, [active, dir, watch, albumPath]); // eslint-disable-line react-hooks/exhaustive-deps

  // Write one album's album.json: only if no one else changed that file since the app last wrote or
  // took it in (a file the app has not seen yet: only when the app's copy is the newer one), never into
  // a folder that is moving, and never for an album that is gone. → true when written.
  async function syncAlbumJson(id) {
    const latest = () => (activeRef.current?.id === id ? activeRef.current : projectsRef.current.find((x) => x.id === id));
    const p = latest(), was = known.current.get(id);
    if (!p || !dir || moving.current) return false;
    if (was != null && sameJson(JSON.stringify(buildAlbumJson(p)), was)) return false;
    try {
      if (!(await canWriteQuietly(dir))) return false;
      const path = `${albumPath(p)}/album.json`;
      const file = await readBlobFrom(dir, path).catch(() => null);
      const onDisk = file ? await file.text() : null;
      const free = onDisk == null ? was == null : was != null ? sameJson(onDisk, was)
        : file.lastModified <= (p.updatedAt || 0) || sameJson(onDisk, JSON.stringify(buildAlbumJson(p)));
      if (!free) return false; // someone else's change: the watcher or the folder scan takes it in first
      const now = latest(); // moved, renamed, deleted or written meanwhile? then not this time
      if (!now || moving.current || known.current.get(id) !== was || `${albumPath(now)}/album.json` !== path) return false;
      const text = JSON.stringify(buildAlbumJson(now), null, 2);
      noteWrite(id, text);
      await writeToDir(dir, path, new Blob([text], { type: 'application/json' }))
        .catch((e) => { if (was == null) known.current.delete(id); else known.current.set(id, was); throw e; });
      return true;
    } catch { return false; }
  }

  // Discover groups/albums created ON DISK (e.g. by a separate Claude Code session) and reconcile them
  // into the app. Groups are matched/created by folder name + parent; albums by their album.json `id`
  // (or, lacking one, folder path) so re-scans don't duplicate. Idempotent — a no-op when nothing new.
  async function importFromFolder(silent = false, opts = {}) {
    const d = opts.dir || dir; const ign = opts.ignored || ignored;
    if (!d) return { groups: 0, albums: 0 };
    let scan;
    try { if (!(await ensureWritable(d))) return { groups: 0, albums: 0 }; scan = await scanAlbums(d, ign); }
    catch (e) { if (!silent) toast(t('Folder scan failed: {error}', { error: e.message || e }), 'error'); return { groups: 0, albums: 0 }; }
    const curGroups = opts.groups || groupsRef.current, curProjects = opts.projects || projectsRef.current;
    const { newGroups, newProjects } = planImport(scan.albums, curGroups, curProjects, () => uid('g_'), () => uid('p_'));
    // Pick up in-place edits to albums the app already knows (any album, open or not).
    let refreshed = 0;
    for (const { project, json } of planRefresh(scan.albums, curGroups, await listProjects())) {
      const text = JSON.stringify(json), k = known.current.get(project.id);
      if (isOurs(text) || (k != null && sameJson(text, k))) continue; // the app's own write, or already taken in
      const open = activeRef.current?.id === project.id;
      const merged = await backfillTracks(mergeSkeleton(open ? activeRef.current : project, json), d);
      known.current.set(project.id, text);
      if (open && activeRef.current?.id === project.id) updateProject(() => merged);
      else await saveProject(merged);
      refreshed++;
    }
    if (refreshed) { await refreshProjects(); flashSynced(); }
    if (!newGroups.length && !newProjects.length) return { groups: 0, albums: 0, refreshed };
    for (const np of newProjects) np.proj = await backfillTracks(np.proj, d); // attach pre-existing audio
    for (const g of newGroups) await saveGroup(g);
    for (const np of newProjects) await saveProject(np.proj);
    // Stamp an id into agent-created album.json files that lacked one, so future scans dedupe by id.
    for (const np of newProjects) if (np.writeBack) { try { await writeToDir(d, `${np.path}/album.json`, new Blob([JSON.stringify(buildAlbumJson(np.proj), null, 2)], { type: 'application/json' })); } catch { /* best-effort */ } }
    await ensureGrouped(d); // discovered root-level albums must land in a group too
    await refreshGroups(); await refreshProjects();
    if (!silent) flashSynced();
    return { groups: newGroups.length, albums: newProjects.length, refreshed };
  }
  importRef.current = importFromFolder;

  // Periodic structure scan (slower than the album.json watcher) so on-disk additions appear on their own.
  useEffect(() => {
    if (!dir || !watch) return;
    const iv = setInterval(() => { importRef.current?.(true); }, 7000);
    return () => clearInterval(iv);
  }, [dir, watch]);

  // ── Attachments (style guides / inspirations / notes) ──────────────────────────────────────
  const attFilename = (name, kind, id) => {
    const base = sanitizeFilename((name || 'note').replace(/\.[^.]+$/, '')) || 'note';
    const ext = kind === 'note' ? 'md' : (name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() || 'bin');
    return `attachments/${base}_${id.slice(-4)}.${ext}`;
  };
  // Attachments belong to the open album, or to a group (liner notes for a set of albums) when the
  // dialog was opened from a group. Files mirror to <that folder>/attachments/.
  const [attGroupId, setAttGroupId] = useState(null);
  function attOwner() {
    const g = attGroupId && groupsRef.current.find((x) => x.id === attGroupId);
    if (!g) return { path: albumPath(activeRef.current), set: async (fn) => { updateProject((p) => ({ ...p, attachments: fn(p.attachments || []) })); writeSkeleton(); } };
    return {
      path: groupFolderPath(g, groupsRef.current),
      set: async (fn) => { const cur = (await listGroups()).find((x) => x.id === g.id) || g; await saveGroup({ ...cur, attachments: fn(cur.attachments || []) }); await refreshGroups(); },
    };
  }
  async function writeAttachment(path, file, blob) {
    if (!dir) return;
    try { if (await ensureWritable(dir)) await writeToDir(dir, `${path}/${file}`, blob); } catch { /* best-effort */ }
  }
  async function addNote({ name, text, source }) {
    const o = attOwner(); const id = uid('a_'); const file = attFilename(name, 'note', id);
    await putAttachment(id, { kind: 'note', text });
    await o.set((l) => [...l, { id, name, kind: 'note', mime: 'text/markdown', size: text.length, source, createdAt: Date.now(), file }]);
    await writeAttachment(o.path, file, new Blob([text], { type: 'text/markdown' }));
  }
  async function addFiles(files, source) {
    const o = attOwner();
    for (const f of files) {
      const id = uid('a_'); const file = attFilename(f.name, 'file', id);
      await putAttachment(id, { kind: 'file', blob: f });
      await o.set((l) => [...l, { id, name: f.name, kind: 'file', mime: f.type, size: f.size, source, createdAt: Date.now(), file }]);
      await writeAttachment(o.path, file, f);
    }
  }
  async function removeAttachment(a) {
    const o = attOwner();
    await deleteAttachment(a.id);
    await o.set((l) => l.filter((x) => x.id !== a.id));
    if (dir) { try { await removeFromDir(dir, `${o.path}/${a.file}`); } catch { /* may already be gone */ } }
  }
  async function downloadAttachment(a) { const rec = await getAttachment(a.id); if (rec?.blob) download(rec.blob, a.name); }
  // Write every attachment file to a folder (used when a backup folder is first chosen).
  async function flushAttachments(list, path, d) {
    for (const a of list || []) {
      try {
        const rec = await getAttachment(a.id); if (!rec) continue;
        const blob = rec.kind === 'note' ? new Blob([rec.text || ''], { type: 'text/markdown' }) : rec.blob;
        await writeToDir(d, `${path}/${a.file}`, blob);
      } catch { /* best-effort */ }
    }
  }

  // ── Groups + albums ───────────────────────────────────────────────────────────────────────
  // Run a folder operation guarded by permission; failures are surfaced to the console, not fatal.
  async function fsOp(fn) { if (!dir) return; try { if (await ensureWritable(dir)) await fn(dir); } catch (e) { console.warn('folder sync failed:', e); } }

  // A rename or a move changes where an album's folder IS, so it happens on disk first: if the
  // folder can't be moved the app keeps the old name too, and the two never drift apart. → true when done.
  async function moveFolder(from, to) {
    if (!dir || from === to) return true;
    moving.current++;
    try {
      if (!(await ensureWritable(dir))) throw new Error(t('the backup folder is locked — click its name in the top bar to unlock it'));
      await moveDir(dir, from, to);
      return true;
    } catch (e) { toast(t('Nothing was changed — the folder could not be moved: {error}', { error: e.message || e }), 'error'); return false; } finally { moving.current--; }
  }
  // Names of the folders inside a group: a new or moved item takes one that is still free there.
  const namesIn = (parentId, skipId) => siblingNames(parentId, groupsRef.current, projectsRef.current, skipId);
  const tookName = (name) => toast(t('That name is already used there, so it is now “{name}”.', { name }));
  // While songs are being made for an album its folder must stay where it is.
  const jobsOn = (albumIds) => jobsRef.current.some((j) => (j.state === 'queued' || j.state === 'running') && albumIds.has(j.projectId));
  const albumsUnder = (groupId) => { const ids = descendantIds(groupId, groupsRef.current); return new Set(projectsRef.current.filter((p) => ids.has(p.parentId)).map((p) => p.id)); };
  const busyNote = () => toast(t('Songs are being generated here — try again when the queue is done, or cancel them in the queue.'), 'error');
  // Save an album whose place or name changed, wherever it is shown. (A move alone is not new content.)
  async function saveMoved(p, up) {
    const base = activeRef.current?.id === p.id ? activeRef.current : p;
    const next = await saveProject({ ...base, ...up }, { keepTime: (up.title ?? base.title) === base.title });
    if (activeRef.current?.id === p.id) { activeRef.current = next; setActive(next); }
    putLocal(next);
    return next;
  }

  async function newAlbum(parentId = null) {
    const p = await saveProject({ id: uid('p_'), title: uniqueName(t('New album'), namesIn(parentId)), artist: '', description: '', meta: {}, parentId: parentId || null, tracks: [], createdAt: Date.now() });
    putLocal(p);
    writeSkeleton(p); // create the album's folder + album.json on disk immediately
    go('album', p.id, { rename: true }); // shown at once, its title ready to type over
  }
  async function newGroup(parentId = null) {
    const g = await saveGroup({ id: uid('g_'), name: uniqueName(t('New group'), namesIn(parentId), 'Group'), parentId: parentId || null });
    setGroupsNow([...groupsRef.current, g]);
    if (parentId) setExpanded((s) => new Set(s).add(parentId));
    fsOp((d) => ensureDir(d, groupFolderPath(g, groupsRef.current))); // create the group folder now
    return g; // the sidebar puts its name straight into edit
  }
  async function renameGroup(g, raw) {
    const cur = groupsRef.current.find((x) => x.id === g.id); if (!cur) return;
    const name = uniqueName(raw, namesIn(cur.parentId, cur.id), cur.name);
    if (name === cur.name) return;
    if (jobsOn(albumsUnder(cur.id))) return busyNote();
    const next = { ...cur, name }, after = groupsRef.current.map((x) => (x.id === cur.id ? next : x));
    if (!(await moveFolder(groupFolderPath(cur, groupsRef.current), groupFolderPath(next, after)))) return;
    await saveGroup(next); setGroupsNow(groupsRef.current.map((x) => (x.id === cur.id ? next : x)));
    if (name !== String(raw).trim()) tookName(name);
  }
  async function renameAlbum(a, raw) {
    const cur = await freshProject(a.id); if (!cur) return;
    const title = uniqueName(raw, namesIn(cur.parentId, cur.id), cur.title);
    if (title === cur.title) return;
    if (jobsOn(new Set([cur.id]))) return busyNote();
    if (!(await moveFolder(albumFolderPath(cur, groupsRef.current), albumFolderPath({ ...cur, title }, groupsRef.current)))) return;
    await updateProjectById(cur.id, (p) => ({ ...p, title }));
    syncAlbumJson(cur.id); // the title inside album.json follows
    if (title !== String(raw).trim()) tookName(title);
  }
  // Shown at once, saved behind it: typing in a group's notes never waits for the database.
  function changeGroup(g, up) { const next = { ...g, ...up }; setGroupsNow(groupsRef.current.map((x) => (x.id === g.id ? next : x))); saveGroup(next).catch(() => {}); }
  async function removeGroup(g0) {
    const g = groupsRef.current.find((x) => x.id === g0.id); if (!g) return;
    const parent = g.parentId || null;
    const kids = [...groupsRef.current.filter((x) => x.parentId === g.id).map((item) => ({ kind: 'group', item })), ...projectsRef.current.filter((x) => x.parentId === g.id).map((item) => ({ kind: 'album', item }))];
    const att = g.attachments?.length ? t('; its {count} attachment(s) are deleted', { count: g.attachments.length }) : '';
    const msg = !parent && kids.some((k) => k.kind === 'album')
      ? t('Delete group “{name}”? Its sub-groups move to the top level and its albums into “Ungrouped”{value}.', { name: g.name, value: att })
      : t('Delete group “{name}”? Its albums and sub-groups move up a level{value}.', { name: g.name, value: att });
    if (!(await ask.confirm(msg, { title: t('Delete group'), ok: t('Delete group'), danger: true }))) return;
    if (jobsOn(albumsUnder(g.id))) return busyNote();
    // Each child moves up a level under a name that is free there — folder first, then the record, so
    // a move that fails stops everything with disk and app still agreeing.
    const taken = namesIn(parent, g.id);
    for (const { kind, item } of kids) {
      const gs = groupsRef.current;
      if (kind === 'group') {
        const next = { ...item, parentId: parent, name: uniqueName(item.name, taken, 'Group') }, after = gs.map((x) => (x.id === item.id ? next : x));
        taken.push(next.name);
        if (!(await moveFolder(groupFolderPath(item, gs), groupFolderPath(next, after)))) return;
        await saveGroup(next); setGroupsNow(after);
      } else {
        const title = uniqueName(item.title, taken, 'Album'); taken.push(title);
        if (!(await moveFolder(albumFolderPath(item, gs), albumFolderPath({ ...item, parentId: parent, title }, gs)))) return;
        const next = await saveMoved(item, { parentId: parent, title });
        if (title !== item.title) syncAlbumJson(next.id);
      }
    }
    const gPath = groupFolderPath(g, groupsRef.current);
    await fsOp(async (d) => {
      if (g.attachments?.length) { try { await removeDir(d, `${gPath}/attachments`); } catch { /* */ } }
      try { await removeFromDir(d, gPath); } catch { /* not empty / already gone */ }
    });
    for (const a of g.attachments || []) await deleteAttachment(a.id);
    await deleteGroup(g.id); setGroupsNow(groupsRef.current.filter((x) => x.id !== g.id));
    if (groupViewId === g.id) go('home');
    await ensureGrouped(); await refreshGroups(); await refreshProjects(); // albums of a top-level group land in "Ungrouped"
    const a = activeRef.current && (await getProject(activeRef.current.id));
    if (a) { activeRef.current = a; setActive(a); }
  }
  async function moveItem(kind, id, parentId) {
    parentId = parentId || null;
    if (kind === 'group') {
      const g = groupsRef.current.find((x) => x.id === id);
      if (!g || (g.parentId || null) === parentId || (parentId && descendantIds(id, groupsRef.current).has(parentId))) return;
      if (jobsOn(albumsUnder(id))) return busyNote();
      const next = { ...g, parentId, name: uniqueName(g.name, namesIn(parentId, id), 'Group') }, after = groupsRef.current.map((x) => (x.id === id ? next : x));
      if (!(await moveFolder(groupFolderPath(g, groupsRef.current), groupFolderPath(next, after)))) return;
      await saveGroup(next); setGroupsNow(groupsRef.current.map((x) => (x.id === id ? next : x)));
      if (next.name !== g.name) tookName(next.name);
    } else {
      const p = await freshProject(id);
      if (!p || !parentId || p.parentId === parentId) return; // an album always lives in a group
      if (jobsOn(new Set([id]))) return busyNote();
      const title = uniqueName(p.title, namesIn(parentId, id), 'Album');
      if (!(await moveFolder(albumFolderPath(p, groupsRef.current), albumFolderPath({ ...p, parentId, title }, groupsRef.current)))) return;
      const next = await saveMoved(p, { parentId, title });
      if (title !== p.title) { syncAlbumJson(next.id); tookName(title); }
    }
    if (parentId) setExpanded((s) => new Set(s).add(parentId));
  }
  // 📂 Open a folder in File Explorer. A web page can't launch programs, so: under the local launcher
  // the dev server opens it; otherwise the one-time folder helper (tools/folder-helper) handles a
  // musicstudio-open: link. Both need the backup folder's absolute path (Settings) — the browser
  // never reveals it. Without them, the path is copied.

  async function copyPath(rel) {
    const back = rel.replace(/\//g, '\\');
    const abs = prefs.backupPath ? `${prefs.backupPath.replace(/[\\/]+$/, '')}${back ? '\\' + back : ''}` : '';
    if (!abs) {
      setModal('settings');
      return toast(t('📂 Set the backup folder’s full path in Settings once — then 📂 opens Explorer'));
    }
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
      try {
        const r = await fetch('/__open-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: abs }) });
        if (r.ok) return toast(t('📂 Opened in Explorer'));
      } catch { /* not the dev server — try the helper */ }
    }
    if (prefs.folderHelper) { location.href = 'musicstudio-open:' + encodeURIComponent(abs); return toast(t('📂 Opening in Explorer…')); }
    try { await navigator.clipboard.writeText(abs); } catch { /* */ }
    toast(t('📋 Path copied — install the folder helper (Settings) so 📂 opens Explorer'));
  }
  // File pickers open in the folder of what's on screen: the attachments' owner, the open album, the
  // selected group — else the backup root.
  useEffect(() => {
    setPickerStart(async () => {
      if (!dir || !(await canWriteQuietly(dir))) return null;
      const g = (attGroupId && modal === 'attachments' ? groups.find((x) => x.id === attGroupId) : null) || (!active && groupViewId ? groups.find((x) => x.id === groupViewId) : null);
      const rel = g ? groupFolderPath(g, groups) : active ? albumPath(active) : '';
      return (await dirAt(dir, rel)) || dir;
    });
  });
  const copyAlbumPath = (p) => copyPath(albumPath(p));
  const copyGroupPath = (g) => copyPath(groupFolderPath(g, groups));

  // ── Where you are ─────────────────────────────────────────────────────────────────────────
  // One function decides what the main pane shows, and the address bar follows it — so Back and
  // Forward, a reload and a bookmark all land on the same album, group, playlist or the Library.
  const navOpts = useRef(null), navSeq = useRef(0), backTo = useRef({ view: 'home', id: null });
  function go(view, id = null, opts = null) {
    navOpts.current = opts;
    const h = routeHash(view, id);
    if (location.hash === h) routeRef.current({ view, id }); else location.hash = h;
  }
  async function applyRoute(r, boot = false) {
    const o = navOpts.current, my = ++navSeq.current; navOpts.current = null;
    let { view, id } = r;
    if (view === 'album') {
      const p = activeRef.current?.id === id ? activeRef.current : await getProject(id);
      if (my !== navSeq.current) return; // a newer navigation overtook this one
      if (!p) { view = 'home'; id = null; history.replaceState(null, '', '#/'); if (!boot) toast(t('That album is no longer here.'), 'error'); }
      else {
        if (activeRef.current?.id !== id) { activeRef.current = p; setActive(p); }
        setEdNav({ id, track: o?.track ? { id: o.track } : null, rename: !!o?.rename });
      }
    }
    if (view !== 'album') { activeRef.current = null; setActive(null); }
    if (view !== 'library' && view !== 'cloud') backTo.current = { view, id };
    setGroupViewId(view === 'group' ? id : null);
    setPlaylistId(view === 'playlist' ? id : null);
    setShowLibrary(view === 'library'); setShowCloud(view === 'cloud');
    if (view === 'cloud' && !boot && !drive) connectDrive();
    setSetting('lastRoute', view === 'home' ? '' : routeHash(view, id)).catch(() => {});
  }
  routeRef.current = applyRoute;
  useEffect(() => {
    const onHash = () => { if (ready.current) routeRef.current(parseRoute(location.hash)); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const openAlbum = (id, trackId = null) => go('album', id, trackId ? { track: trackId } : null);
  // "/" jumps to the search box, "?" lists the keyboard shortcuts — unless you are typing somewhere.
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('.backdrop, :popover-open')) return;
      if (e.key === '/') { e.preventDefault(); [...document.querySelectorAll('input[type=search]')].find((el) => el.offsetParent)?.focus(); }
      else if (e.key === '?') { e.preventDefault(); setModal('keys'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Files dropped on the page: audio goes into the open album — and the browser never leaves the app
  // to "open" a dropped file.
  useEffect(() => {
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    const over = (e) => { if (!hasFiles(e) || e.defaultPrevented) return; e.preventDefault(); e.dataTransfer.dropEffect = activeRef.current && !document.querySelector('.backdrop') ? 'copy' : 'none'; };
    const drop = (e) => {
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      const p = activeRef.current; if (document.querySelector('.backdrop')) return;
      const audio = [...e.dataTransfer.files].filter((f) => f.type.startsWith('audio/') || AUDIO_RE.test(f.name));
      if (!p) return toast(t('Open an album first, then drop audio files on it.'), 'error');
      if (!audio.length) return toast(t('Only audio files can be dropped here.'), 'error');
      uploadTracks(p.id, audio).then(() => toast(t.n('{n} file added to “{title}”', '{n} files added to “{title}”', audio.length, { title: p.title || t('Untitled') })));
    };
    window.addEventListener('dragover', over); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  });

  async function newPlaylist() {
    const pl = await savePlaylist({ id: uid('pl_'), name: uniqueName(t('New playlist'), playlists.map((x) => x.name), 'Playlist'), kind: 'static', items: [], rule: { field: 'all' }, createdAt: Date.now() });
    setPlaylists((ls) => [pl, ...ls]); go('playlist', pl.id);
    return pl; // the sidebar puts its name straight into edit
  }
  // Shown at once, saved behind it: typing in a playlist rule never waits for the database.
  function changePlaylist(pl) { setPlaylists((ls) => ls.map((x) => (x.id === pl.id ? pl : x))); savePlaylist(pl).catch(() => {}); }
  function renamePlaylist(pl, name) { if (name && name !== pl.name) changePlaylist({ ...pl, name }); }
  async function removePlaylist(pl) {
    if (!(await ask.confirm(t('Delete playlist “{name}”?', { name: pl.name }), { title: t('Delete playlist'), ok: t('Delete'), danger: true }))) return;
    await deletePlaylist(pl.id); setPlaylists((ls) => ls.filter((x) => x.id !== pl.id));
    if (playlistId === pl.id) go('home');
  }
  function addTracksToPlaylist(items, plId) {
    const pl = playlists.find((p) => p.id === plId); if (!pl) return;
    changePlaylist({ ...pl, items: [...(pl.items || []), ...items] });
    toast(t('＋ Added {count} to “{name}”', { count: items.length, name: pl.name }));
  }

  // Album cover: store the image blob, mirror it to the folder as cover.<ext>, embed in exports.
  const [coverUrl, setCoverUrl] = useState(null);
  useEffect(() => {
    let url = null; const id = active?.cover?.id;
    if (id) getClip(id).then((b) => { if (b) { url = URL.createObjectURL(b); setCoverUrl(url); } }); else setCoverUrl(null);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [active?.cover?.id]);
  async function setCover(file) {
    const ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() || (file.type === 'image/png' ? 'png' : 'jpg');
    const id = uid('cover_'); await putClip(id, file);
    const old = activeRef.current?.cover?.id;
    updateProject((p) => ({ ...p, cover: { id, mime: file.type || 'image/jpeg', file: `cover.${ext}` } }));
    if (old) deleteClip(old);
    if (dir) { try { if (await ensureWritable(dir)) await writeToDir(dir, `${albumPath(activeRef.current)}/cover.${ext}`, file); } catch { /* */ } }
    writeSkeleton();
  }
  async function clearCover() {
    const old = activeRef.current?.cover?.id;
    updateProject((p) => ({ ...p, cover: null }));
    if (old) deleteClip(old);
    writeSkeleton();
  }

  // A copy is independent of its original: every track gets its own audio clip and its own file in
  // the copy's folder, attachments and the cover are copied too. (Other takes and stems stay with the
  // original — sharing them is how deleting a copy used to destroy the original's audio.)
  async function duplicateAlbum(a) {
    const src = a && (await freshProject(a.id)); if (!src) return;
    const copy = { ...src, id: uid('p_'), title: uniqueName(t('{title} (copy)', { title: src.title || t('Album') }), namesIn(src.parentId)), cover: null, attachments: [], createdAt: Date.now() };
    const path = albumFolderPath(copy, groupsRef.current);
    const canWrite = !!dir && (await ensureWritable(dir).catch(() => false));
    const put = async (name, blob) => { if (!canWrite || !name) return null; try { await writeToDir(dir, `${path}/${name}`, blob); return name; } catch { return null; } };
    copy.tracks = [];
    for (const tk of src.tracks || []) {
      const nt = { ...tk, id: uid('t_'), clipId: null, backupFile: null, importFile: undefined, takes: [], stems: undefined, repId: undefined, takeNote: '', error: '' };
      const b = tk.clipId ? await getClip(tk.clipId) : null;
      if (b) { nt.clipId = uid('clip_'); await putClip(nt.clipId, b); nt.backupFile = await put(`${sanitizeFilename(nt.title)}_${nt.clipId.slice(-5)}.${extOf(b.type, nt.fileName)}`, b); }
      nt.status = nt.clipId ? 'ready' : 'idle';
      copy.tracks.push(nt);
    }
    for (const at of src.attachments || []) {
      const rec = await getAttachment(at.id); if (!rec) continue;
      const id = uid('a_'); await putAttachment(id, rec);
      copy.attachments.push({ ...at, id });
      await put(at.file, rec.kind === 'note' ? new Blob([rec.text || ''], { type: 'text/markdown' }) : rec.blob);
    }
    if (src.cover?.id) { const cb = await getClip(src.cover.id); if (cb) { const cid = uid('cover_'); await putClip(cid, cb); copy.cover = { ...src.cover, id: cid }; await put(src.cover.file, cb); } }
    const saved = await saveProject(copy); putLocal(saved); writeSkeleton(saved);
    go('album', saved.id);
  }

  // Drag the sidebar/main divider; persist the width.
  function startResize(e) {
    e.preventDefault();
    let latest = sidebarW;
    const move = (ev) => { latest = Math.min(560, Math.max(180, document.documentElement.dir === 'rtl' ? window.innerWidth - ev.clientX : ev.clientX)); setSidebarW(latest); };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.style.userSelect = ''; setSetting('sidebarW', latest); };
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }
  async function removeAlbum(a0) {
    const a = await freshProject(a0.id); if (!a) return;
    const n = (a.tracks || []).filter((tk) => tk.clipId).length;
    const msg = n ? t.n('“{title}” and its {n} song will be deleted — from this app and from the album’s folder. This cannot be undone.', '“{title}” and its {n} songs will be deleted — from this app and from the album’s folder. This cannot be undone.', n, { title: a.title || t('Untitled') })
      : t('Delete “{title}”? This cannot be undone.', { title: a.title || t('Untitled') });
    if (!(await ask.confirm(msg, { title: t('Delete album'), ok: t('Delete album'), danger: true }))) return;
    if (jobsOn(new Set([a.id]))) return busyNote();
    const path = albumFolderPath(a, groupsRef.current), others = projectsRef.current.filter((p) => p.id !== a.id);
    await deleteProject(a.id, new Set(others.flatMap(albumClipIds))); // audio another album still points at stays
    setProjectsNow(others);
    if (activeRef.current?.id === a.id) go('home');
    // Albums made before names were kept unique may share one folder: then it stays, for the other one.
    if (others.some((p) => albumFolderPath(p, groupsRef.current) === path)) toast(t('Its folder was kept — another album uses the same one.'));
    else fsOp((d) => removeDir(d, path)); // the album's folder (audio, album.json, attachments)
  }
  // Delete tracks from the open album. Undoable for a few seconds; only when that time is up are
  // their audio and files really removed — and only what nothing else still uses.
  function removeTracks(ids) {
    const p = activeRef.current; if (!p) return;
    const set = new Set(ids), projectId = p.id, order = (p.tracks || []).map((tk) => tk.id);
    const gone = (p.tracks || []).filter((tk) => set.has(tk.id)).map((tk) => (tk.status === 'queued' || tk.status === 'gen' ? { ...tk, status: tk.clipId ? 'ready' : 'idle' } : tk));
    if (!gone.length) return;
    if (jobsRef.current.some((j) => j.state === 'running' && j.projectId === projectId && set.has(j.trackId))) return busyNote();
    for (const j of jobsRef.current) if (j.state === 'queued' && j.projectId === projectId && set.has(j.trackId)) setJob(j.id, { state: 'cancelled', at: Date.now() });
    updateProject((pp) => ({ ...pp, tracks: (pp.tracks || []).filter((tk) => !set.has(tk.id)) }));
    toast(gone.length === 1 ? t('“{title}” deleted', { title: gone[0].title || t('Untitled') }) : t.n('{n} track deleted', '{n} tracks deleted', gone.length), {
      action: { label: t('Undo'), run: async () => {
        await updateProjectById(projectId, (pp) => ({ ...pp, tracks: restoreItems(pp.tracks || [], gone, order) }));
        requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector(`.trk[data-track="${CSS.escape(gone[0].id)}"]`)?.focus())); // back where the keyboard was
      } },
      onExpire: () => purgeTracks(projectId, gone),
    });
  }
  async function purgeTracks(projectId, gone) {
    try {
      const all = await listProjects(), used = new Set(all.flatMap(albumClipIds));
      for (const c of gone.flatMap(trackClipIds)) if (!used.has(c)) await deleteClip(c);
      const p = all.find((x) => x.id === projectId); if (!p || !dir) return;
      // Only files the app wrote for the deleted tracks, and none another track still uses (one may be
      // linked to the very same file).
      const keep = new Set((p.tracks || []).flatMap(trackFiles)), base = albumFolderPath(p, groupsRef.current);
      await fsOp(async (d) => { for (const f of gone.flatMap(trackOwnFiles)) if (!keep.has(f)) await removeFromDir(d, `${base}/${f}`).catch(() => {}); });
      syncAlbumJson(projectId);
    } catch (e) { console.warn('clean-up after deleting tracks failed:', e); }
  }

  async function pickBackup() {
    try {
      const h = await pickBackupDir();
      if (await looksLikeAppFolder(h)) { toast(t('That folder is (or contains) the Music Studio app. Choose a folder OUTSIDE the app so generated audio and album skeletons never mix with the running code.'), { tone: 'error', ms: 12000 }); return; }
      await ensureWritable(h); await setBackupDir(h); setDir(h);
      try { await writeToDir(h, 'AGENT.md', new Blob([rootAgentMarkdown()], { type: 'text/markdown' })); } catch { /* best-effort */ }
      if (activeRef.current) { writeSkeleton(activeRef.current, h); flushAttachments(activeRef.current.attachments, albumPath(activeRef.current), h); }
      for (const g of groups) if (g.attachments?.length) flushAttachments(g.attachments, groupFolderPath(g, groups), h);
      importFromFolder(true, { dir: h }); // discover any groups/albums already on disk
    } catch (e) { if (e?.name !== 'AbortError') toast(e.message, 'error'); }
  }
  async function dropBackup() { await clearBackupDir(); setDir(null); }

  // ── Publish (device sync) — a second folder finished albums are written to as tagged tracks ──
  async function pickPublish() {
    try { const h = await pickBackupDir(); await ensureWritable(h); await setPublishDir(h); setPubDir(h); toast(t('⇪ Publishing to {name}', { name: h.name })); }
    catch (e) { if (e?.name !== 'AbortError') toast(e.message, 'error'); }
  }
  async function dropPublish() { await clearPublishDir(); setPubDir(null); }
  async function saveSyncMap(m) { setSyncMap(m); await setSetting('deviceSync', m); }
  async function publishOne(p) {
    if (!pubDir) { toast(t('Set a publish folder in Settings first')); setModal('settings'); return; }
    try {
      toast(t('⇪ Publishing “{title}”…', { title: p.title }));
      const n = await publishAlbum(p, pubDir);
      if (n) { await saveSyncMap({ ...syncMap, [p.id]: { on: true, at: Date.now() } }); await notePublished([p]); } // published = synced
      toast(n ? t.n('⇪ “{title}” → {name} ({n} track)', '⇪ “{title}” → {name} ({n} tracks)', n, { title: p.title, name: pubDir.name }) : t('No ready tracks to publish yet'));
    } catch (e) { toast(t('Publish failed: {error}', { error: e.message || e }), 'error'); }
  }
  // Reconcile the device folder with the chosen album set: publish missing/stale, remove deselected.
  // Returns the new sync map (or null on failure) so the Drive channel can publish the result.
  async function applySync(selIds, { quiet = false } = {}) {
    if (!pubDir) return null;
    setSyncBusy(t('Scanning…'));
    try {
      if (!(await ensureWritable(pubDir))) throw new Error(t('Publish folder permission denied.'));
      const m = {};
      for (const p of projects) if (selIds.has(p.id)) m[p.id] = { on: true, at: syncMap[p.id]?.at || 0 };
      const dirs = await listAlbumDirs(pubDir);
      const plan = planSync(projects, m, dirs);
      let wrote = 0;
      for (const p of plan.toWrite) {
        setSyncBusy(t('Publishing {value}/{count}…', { value: ++wrote, count: plan.toWrite.length }));
        if (await publishAlbum(p, pubDir)) m[p.id] = { on: true, at: Date.now() };
      }
      for (const name of plan.toRemove) { setSyncBusy(t('Removing {name}…', { name: name })); await removeDir(pubDir, name); }
      await saveSyncMap(m);
      await notePublished(plan.toWrite, m);
      setSyncBusy('');
      if (!quiet) setModal(null);
      toast(t('📱 Synced — {count} published, {count2} removed, {size} on device', { count: plan.toWrite.length, count2: plan.toRemove.length, size: selIds.size }));
      return m;
    } catch (e) { setSyncBusy(''); toast(t('Sync failed: {error}', { error: e.message || e }), 'error'); return null; }
  }

  // ── File tags follow the app ──────────────────────────────────────────────────────────────
  // What Explorer and players show for a file (title, album, artist, track no., genre, year, cover…)
  // is kept equal to the app. ~5s after edits settle, every master file (backup folder) and published
  // copy whose tags are stale is rewritten — tags only, audio untouched; a published track that was
  // renamed, renumbered or re-edited is re-rendered instead. Per-file fingerprints (setting
  // 'fileTagSigs') remember what was written, so unchanged files are never touched. One pass at a time;
  // never prompts for folder permission (waits until the folder is unlocked by a click).
  const tagRun = useRef({ busy: false, again: false });
  const tagSyncRef = useRef(null);
  async function notePublished(list, onMap = null) { // after a full publish: those folders are current
    const sigs = await getSetting('fileTagSigs', {});
    for (const p of list) sigs['p:' + p.id] = publishState(p);
    if (onMap) for (const k of Object.keys(sigs)) if (k.startsWith('p:') && !onMap[k.slice(2)]) delete sigs[k];
    await setSetting('fileTagSigs', sigs);
  }
  async function runTagSync() {
    const run = tagRun.current;
    if (run.busy) { run.again = true; return; }
    run.busy = true;
    let n = 0; const republished = [];
    try {
      const canM = await canWriteQuietly(dir), canP = await canWriteQuietly(pubDir);
      if (!canM && !canP) return;
      const sigs = await getSetting('fileTagSigs', {});
      const tick = () => { if (++n % 10 === 0) toast(t('🏷 Updating file tags… {n2}', { n2: n })); };
      for (const p of projects) {
        let pic; const picture = async () => (pic === undefined ? (pic = await coverPicture(p)) : pic);
        if (canM) for (const m of masterTargets(p)) {
          if (sigs['m:' + m.trackId] === m.sig) continue;
          const path = `${albumFolderPath(p, groups)}/${m.file}`;
          try { await writeToDir(dir, path, await retagBlob(await readBlobFrom(dir, path), m.ext, { ...m.tags, picture: await picture() })); sigs['m:' + m.trackId] = m.sig; tick(); }
          catch { /* missing or locked (e.g. open in a player) — retried next pass */ }
        }
        if (!canP || !syncMap[p.id]?.on) continue;
        const st = publishTargets(p); if (!st.files.length) continue;
        const prev = sigs['p:' + p.id];
        try {
          if (!prev || prev.folder !== st.folder || prev.names.join('\n') !== st.files.map((f) => f.name).join('\n')) {
            if (prev && prev.folder !== st.folder) await removeDir(pubDir, prev.folder).catch(() => {}); // album renamed
            n += await publishAlbum(p, pubDir); republished.push(p.id);
          } else {
            const ready = (p.tracks || []).filter((tk) => tk.clipId);
            for (const [i, f] of st.files.entries()) {
              const was = prev.sigs[f.trackId] || '';
              if (was === f.sig + f.audio) continue;
              const path = `${st.folder}/${f.name}`;
              const out = was.endsWith(f.audio) // same audio → just the tags
                ? await retagBlob(await readBlobFrom(pubDir, path), f.ext, { ...f.tags, picture: await picture() })
                : (await renderTrackFile(p, ready[i], i, ready.length, await picture())).out;
              await writeToDir(pubDir, path, out); tick();
            }
          }
          sigs['p:' + p.id] = publishState(p);
        } catch { /* retried next pass */ }
      }
      await setSetting('fileTagSigs', sigs);
      if (republished.length) { const at = Date.now(); await saveSyncMap({ ...syncMap, ...Object.fromEntries(republished.map((id) => [id, { on: true, at }])) }); }
      if (n) toast(t.n('🏷 File tags up to date ({n} file updated)', '🏷 File tags up to date ({n} files updated)', n));
    } finally {
      run.busy = false;
      if (run.again) { run.again = false; tagSyncRef.current?.(); }
    }
  }
  useEffect(() => { tagSyncRef.current = runTagSync; });
  // Taste profile for agents (TASTE.md + taste.json at the backup root) — rewritten only when it changes.
  const tasteRef = useRef('');
  useEffect(() => {
    if (!dir) return;
    const tk = setTimeout(async () => {
      if (!(await canWriteQuietly(dir))) return;
      const { json, markdown } = buildTaste(projects, groups);
      if (markdown === tasteRef.current) return;
      try { await writeToDir(dir, 'TASTE.md', new Blob([markdown], { type: 'text/markdown' })); await writeToDir(dir, 'taste.json', new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' })); tasteRef.current = markdown; } catch { /* retried on the next change */ }
    }, 6000);
    return () => clearTimeout(tk);
  }, [projects, groups, dir]);
  useEffect(() => { // debounce: every edit restarts the clock, so typing never triggers a write
    if (!dir && !pubDir) return;
    const tk = setTimeout(() => tagSyncRef.current?.(), 5000);
    return () => clearTimeout(tk);
  }, [projects, groups, dir, pubDir, syncMap]);

  // ── Google Drive channel — the desktop publishes a catalog; a phone publishes sync requests ──
  async function pushCatalog(map = syncMap, appliedAt = null) {
    const at = appliedAt ?? (await getSetting('driveAppliedAt', 0));
    const cat = buildCatalog(projects, groups, map, { device: prefs.deviceName || 'Desktop', appliedAt: at, publishName: pubDir?.name || '' });
    let out = cat; // read-merge-write: other desktops' rows survive, and nothing is written if nothing changed
    const was = await getSetting('driveDevice', cat.device); // the name this desktop last published under
    await driveSync(CATALOG_FILE, { load: () => cat, save: (doc) => { out = doc; }, merge: (a, b) => mergeCatalog(a, b, was) });
    if (was !== cat.device || !(await getSetting('driveDevice', ''))) await setSetting('driveDevice', cat.device);
    setCatalog(out);
    return out;
  }
  // Pull both files. On the desktop, a request set newer than what we last applied is applied now.
  async function pullCloud({ silent = false, apply = true } = {}) {
    const [cat, req] = await Promise.all([driveDownloadJson(CATALOG_FILE), driveDownloadJson(REQUEST_FILE)]);
    setRequests(req);
    let appliedAt = await getSetting('driveAppliedAt', 0);
    if (apply && pubDir && requestsPending(req, appliedAt)) {
      const m = await applySync(new Set(req.want), { quiet: true });
      if (m) { appliedAt = req.updatedAt; await setSetting('driveAppliedAt', appliedAt); await pushCatalog(m, appliedAt); return { applied: true }; }
    }
    // Only overwrite what we show if we're NOT the master (the master's own state is fresher).
    if (cat && (!pubDir || !projects.length)) setCatalog(cat);
    else if (cat && !catalog) setCatalog(cat);
    if (!silent && !cat) toast(t('No library published to Drive yet'));
    return { applied: false };
  }
  async function connectDrive({ silent = false } = {}) {
    setCloudBusy(t('Connecting…'));
    try {
      await driveConnect({ silent });
      setDrive(true);
      await pullCloud({ silent });
      if (pubDir && projects.length) await pushCatalog(); // we're the master — publish the library
      setCloudBusy('');
      if (!silent) toast(t('☁ Drive connected{value}', { value: driveProfile()?.email ? ` — ${driveProfile().email}` : '' }));
    } catch (e) { setCloudBusy(''); if (!silent) toast(t('Drive: {error}', { error: e.message || e })); }
  }
  function disconnectDrive() { driveDisconnect(); setDrive(false); setCatalog(null); setRequests(null); }
  // Handle for the house two-device sync test (CoworkSyncHub/sync-check.mjs via ../sync-recipe.mjs):
  // connect, tick one album on this "phone", and read the wishes back. Nothing it can do that the page can't.
  useEffect(() => {
    window.musicStudioSync = {
      connect: () => connectDrive({ silent: true }),
      want: (id) => saveCloudRequest(new Set([...(requests?.want || []), id])),
      wants: async (id) => (await driveDownloadJson(REQUEST_FILE))?.want?.includes(id) || false,
    };
  });
  // Phone side: publish the full desired album set; the desktop applies it when it next runs.
  async function saveCloudRequest(wantIds) {
    setCloudBusy(t('Saving…'));
    try {
      let req = buildRequests(wantIds, { from: prefs.deviceName || 'Phone', prev: requests, ids: (catalog?.albums || []).map((a) => a.id) });
      await driveSync(REQUEST_FILE, { load: () => req, save: (doc) => { req = doc; }, merge: (a, b) => mergeRequests(a, b, mergeRecords) });
      setRequests(req);
      setCloudBusy('');
      if (pubDir) { await pullCloud({ silent: true }); toast(t('☁ Request saved and applied')); }
      else toast(t('☁ Saved — your desktop will sync these next time it runs'));
    } catch (e) { setCloudBusy(''); toast(t('Save failed: {error}', { error: e.message || e }), 'error'); }
  }

  // Reorganize wizard: create the new groups, then apply each move in order — every from/to path
  // is computed against the tree as it stands at that step, so batch moves compose. Optionally drop
  // groups the moves left empty (walking up, since a parent may empty out in turn).
  async function applyRearrange(plan, prune) {
    let gs = [...groups, ...plan.created]; const ps = new Map(projects.map((p) => [p.id, p]));
    const sources = new Set();
    try {
      for (const g of plan.created) { await saveGroup(g); await fsOp((d) => ensureDir(d, groupFolderPath(g, gs))); }
      let i = 0;
      for (const m of plan.moves) {
        setWizBusy(t('Moving {value}/{count}…', { value: ++i, count: plan.moves.length }));
        if (m.kind === 'group') {
          const g = gs.find((x) => x.id === m.id); if (!g) continue;
          const from = groupFolderPath(g, gs); const next = { ...g, parentId: m.parentId };
          if (g.parentId) sources.add(g.parentId);
          gs = gs.map((x) => (x.id === m.id ? next : x)); await saveGroup(next);
          moving.current++;
          try { await fsOp((d) => moveDir(d, from, groupFolderPath(next, gs))); } finally { moving.current--; }
        } else {
          const p = ps.get(m.id); if (!p) continue;
          const from = albumFolderPath(p, gs); const next = { ...p, parentId: m.parentId };
          if (p.parentId) sources.add(p.parentId);
          ps.set(m.id, next); await saveProject(next, { keepTime: true });
          if (activeRef.current?.id === m.id) { activeRef.current = next; setActive(next); }
          moving.current++;
          try { await fsOp((d) => moveDir(d, from, albumFolderPath(next, gs))); } finally { moving.current--; }
        }
      }
      let pruned = 0;
      for (let id of prune ? sources : []) {
        while (id) {
          const g = gs.find((x) => x.id === id);
          if (!g || g.attachments?.length || gs.some((x) => x.parentId === id) || [...ps.values()].some((p) => p.parentId === id)) break;
          await fsOp((d) => removeFromDir(d, groupFolderPath(g, gs)));
          await deleteGroup(id); gs = gs.filter((x) => x.id !== id); pruned++;
          if (groupViewId === id) go('home');
          id = g.parentId;
        }
      }
      groupsRef.current = gs;
      toast(t('🗂 {count} moved{value}{value2}', { count: plan.moves.length, value: plan.created.length ? t(', {count} group(s) created', { count: plan.created.length }) : '', value2: pruned ? t(', {pruned} empty removed', { pruned: pruned }) : '' }));
      setModal(null);
    } catch (e) { toast(t('Reorganize failed: {error}', { error: e.message || e }), 'error'); }
    setWizBusy(''); await ensureGrouped(); await refreshGroups(); await refreshProjects();
    const a = activeRef.current && (await getProject(activeRef.current.id)); // may have landed in "Ungrouped"
    if (a) { groupsRef.current = await listGroups(); activeRef.current = a; setActive(a); }
  }

  // Build-album wizard: rows are { title, prompt, file } with either side optional. Audio is stored
  // as the track's clip and written to the album folder, so it's ready (no spend); prompt-only rows
  // are gaps to generate; audio-only rows are uploads.
  async function buildAlbum({ title, group, description, rows }) {
    setWizBusy(t('Creating…'));
    try {
      const { parentId, created } = ensureGroupPath(group, groups, () => uid('g_'));
      for (const g of created) await saveGroup(g);
      const all = [...groups, ...created]; groupsRef.current = all;
      const base = { id: uid('p_'), title: uniqueName(title.trim() || t('New album'), siblingNames(parentId, all, projectsRef.current)), artist: '', description: description || '', meta: {}, parentId, createdAt: Date.now() }; // its own folder, never another album's
      const path = albumFolderPath(base, all);
      const canWrite = !!dir && (await ensureWritable(dir).catch(() => false));
      const keep = rows.filter((x) => x.file || x.prompt.trim());
      const tracks = [];
      for (const [i, r] of keep.entries()) {
        setWizBusy(t('Adding {value}/{count}…', { value: i + 1, count: keep.length }));
        const tk = { id: uid('t_'), type: r.prompt.trim() ? 'music' : 'upload', title: r.title.trim() || `Track ${i + 1}`, prompt: r.prompt.trim(), sourceUrl: r.url || '', lengthMs: (prefs.defaultLengthSec || 60) * 1000, ...newTrackModel(prefs), instrumental: false, status: 'idle', gain: 1 };
        if (r.file) {
          const clipId = uid('clip_'); await putClip(clipId, r.file);
          Object.assign(tk, { clipId, fileName: r.file.name, durationMs: await clipDurationMs(r.file), sizeBytes: r.file.size, mime: r.file.type, status: 'ready' });
          if (canWrite) {
            const name = `${sanitizeFilename(tk.title)}_${clipId.slice(-5)}.${extOf(r.file.type, r.file.name)}`;
            try { await writeToDir(dir, `${path}/${name}`, r.file); tk.backupFile = name; } catch { /* stays in the browser store */ }
          }
        }
        tracks.push(tk);
      }
      for (const g of created) await fsOp((d) => ensureDir(d, groupFolderPath(g, all)));
      await saveProject({ ...base, tracks });
      await ensureGrouped(); await refreshGroups(); await refreshProjects(); // ungrouped → "Ungrouped"
      const p = await getProject(base.id); groupsRef.current = await listGroups();
      if (parentId) setExpanded((x) => new Set(x).add(parentId));
      writeSkeleton(p); go('album', p.id);
      setModal(null);
      toast(t('🧩 “{title}” — {count} with audio, {count2} to generate', { title: p.title, count: tracks.filter((tk) => tk.clipId).length, count2: tracks.filter((tk) => !tk.clipId).length }));
    } catch (e) { toast(t('Build failed: {error}', { error: e.message || e }), 'error'); }
    setWizBusy('');
  }

  // ── Generation queue ──────────────────────────────────────────────────────────────────────
  // Every job names its album + track, so a result always lands in THAT album and THAT album's
  // folder — whatever is open when it finishes (the old per-editor loop wrote into whichever album
  // was open). One job at a time; identical content already in the album is reused, not re-bought.
  // ponytail: in memory — a reload drops pending jobs (their tracks go back to plain gaps).
  const [jobs, setJobs] = useState([]); // { id, projectId, trackId, album, title, state: queued|running|done|reused|error|cancelled, error }
  const jobsRef = useRef([]);
  const runningRef = useRef(false);
  const setJobsBoth = (fn) => { jobsRef.current = fn(jobsRef.current); setJobs(jobsRef.current); };
  const setJob = (id, up) => setJobsBoth((js) => js.map((j) => (j.id === id ? { ...j, ...up } : j)));

  // Patch one track of any album: the open one through the editor state, others in the DB. If that
  // album gets opened mid-write, the patch is applied to the open copy too (idempotent).
  async function updateProjectById(projectId, fn) {
    if (activeRef.current?.id === projectId) { updateProject(fn); return; }
    const p = await getProject(projectId); if (!p) return;
    const next = await saveProject(fn(p));
    if (activeRef.current?.id === projectId) { activeRef.current = next; setActive(next); } // opened meanwhile: show what was just saved
    putLocal(next);
  }
  const patchTrack = (projectId, trackId, up) => updateProjectById(projectId, (p) => ({ ...p, tracks: (p.tracks || []).map((tk) => (tk.id === trackId ? { ...tk, ...up } : tk)) }));
  // Uploads are pinned to the album they were started in, like generation.
  async function uploadTracks(projectId, files) {
    const canWrite = !!dir && (await ensureWritable(dir).catch(() => false));
    for (const f of files) {
      const clipId = uid('clip_'); await putClip(clipId, f);
      const tk = { id: uid('t_'), type: 'upload', title: f.name.replace(/\.[^.]+$/, ''), fileName: f.name, clipId, durationMs: await clipDurationMs(f), sizeBytes: f.size, mime: f.type, status: 'ready', gain: 1 };
      const now = await freshProject(projectId); if (!now) return;
      if (canWrite) {
        const name = `${sanitizeFilename(tk.title)}_${clipId.slice(-5)}.${extOf(f.type, f.name)}`;
        try { await writeToDir(dir, `${albumFolderPath(now, groupsRef.current)}/${name}`, f); tk.backupFile = name; } catch { /* stays in the browser store */ }
      }
      await updateProjectById(projectId, (p) => ({ ...p, tracks: [...(p.tracks || []), tk] }));
    }
    const saved = await freshProject(projectId); if (saved) writeSkeleton(saved);
  }
  const freshProject = async (id) => (activeRef.current?.id === id ? activeRef.current : await getProject(id));

  const [spendAsk, setSpendAsk] = useState(null); // pending confirmation before credits are spent
  // Several albums' tracks through ONE spend confirmation (e.g. bulk generate from the Library).
  async function enqueueBatches(batches, opts = {}) {
    if (!opts.confirmed && !opts.overBudget) {
      const budget = +(await getSetting('spendBudget', 0)) || 0, spent = budget ? monthSpend(await getUsage()) : 0;
      if (budget && spent >= budget && !(await ask.confirm(t('This month you have spent {spent} of your {budget} budget. Generate anyway?', { spent: fmtUsd(spent), budget: fmtUsd(budget) }), { title: t('Over budget'), ok: t('Generate anyway'), danger: true }))) return;
      opts = { ...opts, overBudget: true };
    }
    if (prefs.confirmSpend !== false && !opts.confirmed) {
      const items = []; const names = [];
      for (const b of batches) { const p = await freshProject(b.projectId); if (!p) continue; names.push(p.title || 'Album'); items.push(...b.trackIds.map((id) => p.tracks.find((tk) => tk.id === id)).filter(Boolean)); }
      setSpendAsk({ batches, opts, album: names.length > 1 ? `${names.length} albums` : names[0] || 'Album', ...estimateJobs(items.map((tk) => ({ ...tk, videoCount: opts.videos?.length })), { takes: prefs.takes || 1, model: musicModelFor, kind: opts.kind || '' }) });
      return;
    }
    for (const b of batches) await enqueue(b.projectId, b.trackIds, { ...opts, confirmed: true });
  }
  // One change to many albums at once: a write each, then ONE redraw for all of them (a redraw per
  // album made rating 2,000 tracks from the Library take most of a minute). changes: [[projectId, fn]]
  async function updateMany(changes) {
    const saved = new Map();
    for (const [id, fn] of changes) {
      if (activeRef.current?.id === id) { updateProject(fn); continue; }
      const p = await getProject(id); if (!p) continue;
      const next = await saveProject(fn(p)); saved.set(id, next);
      if (activeRef.current?.id === id) { activeRef.current = next; setActive(next); } // opened meanwhile
    }
    if (saved.size) setProjectsNow(projectsRef.current.map((x) => { const s = saved.get(x.id); return s && (s.updatedAt || 0) >= (x.updatedAt || 0) ? s : x; }));
  }
  // fal.ai jobs that were still out when the app closed: pick them up once the folder is back (never paid twice).
  const resumed = useRef(false);
  useEffect(() => {
    if (!dir || resumed.current) return; resumed.current = true;
    falWaiting().then((w) => {
      if (!w.length) return;
      toast(t.n('fal.ai was still making {n} song when the app closed. Picking it up: it is not charged again.', 'fal.ai was still making {n} songs when the app closed. Picking them up: they are not charged again.', w.length));
      for (const id of new Set(w.map((x) => x.projectId))) enqueue(id, [...new Set(w.filter((x) => x.projectId === id).map((x) => x.trackId))], { confirmed: true });
    }).catch(() => {});
  }, [dir]); // eslint-disable-line react-hooks/exhaustive-deps

  // Words from the cowork director (or their undo) → the albums; returns what to put back.
  async function applyDirector(changes) {
    const undo = new Map();
    await updateMany([...new Set(changes.map((c) => c.projectId))].map((id) => [id, (p) => { const [next, u] = applyChanges(p, changes); undo.set(id, u); return next; }]));
    return [...undo.values()].flat();
  }
  // The same change to many tracks across albums (rate or favourite from the Library).
  const patchTracks = (batches, up) => updateMany(batches.map((b) => { const ids = new Set(b.trackIds); return [b.projectId, (p) => ({ ...p, tracks: (p.tracks || []).map((tk) => (ids.has(tk.id) ? { ...tk, ...up } : tk)) })]; }));
  async function enqueue(projectId, trackIds, opts = {}) {
    const p = await freshProject(projectId); if (!p) return;
    const asked = trackIds.map((id) => p.tracks.find((tk) => tk.id === id)).filter(Boolean);
    const other = (tk) => (tk.type === 'music' && !opts.kind && !opts.plan ? songVendor(tk) : null);
    if (asked.some((tk) => !other(tk)) && !apiKey) { toast(t('Set your ElevenLabs API key in Settings first'), 'error'); setModal('settings'); return; }
    const keyless = asked.map(other).find((v) => v && !getKeys()[v.key]);
    if (keyless) { toast(t('Set your {service} API key in Settings first', { service: keyless.service }), 'error'); setModal('settings'); return; }
    if (!dir || !(await ensureWritable(dir))) { toast(t('Connect the backup folder (outside the app) before generating'), 'error'); setModal('settings'); return; }
    if (!opts.confirmed && !opts.viaBatch) return enqueueBatches([{ projectId, trackIds }], { ...opts, viaBatch: true });
    const busy = new Set(jobsRef.current.filter((j) => (j.state === 'queued' || j.state === 'running') && (j.kind || '') === (opts.kind || '')).map((j) => j.trackId));
    const add = trackIds.filter((id) => !busy.has(id)).map((id) => ({ id: uid('j_'), projectId, trackId: id, album: p.title || 'Album', title: p.tracks.find((tk) => tk.id === id)?.title || 'Track', state: 'queued', plan: opts.plan || null, kind: opts.kind || '', videos: opts.videos || null, video: opts.video || null, variation: opts.variation || '' }));
    if (!add.length) return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'default' && add.length > 1) { try { Notification.requestPermission(); } catch { /* */ } }
    if (opts.kind !== 'stems') { const ids = new Set(add.map((j) => j.trackId)); await updateProjectById(projectId, (pp) => ({ ...pp, tracks: (pp.tracks || []).map((tk) => (ids.has(tk.id) ? { ...tk, status: 'queued', error: '' } : tk)) })); } // one write per album, not per track
    setJobsBoth((js) => [...js.filter((j) => j.state === 'queued' || j.state === 'running' || Date.now() - (j.at || 0) < 600000), ...add]);
    runQueue();
  }
  async function cancelJob(job) {
    if (job.state !== 'queued') return;
    setJob(job.id, { state: 'cancelled', at: Date.now() });
    await patchTrack(job.projectId, job.trackId, { status: 'idle' });
  }
  async function runQueue() {
    if (runningRef.current) return;
    runningRef.current = true;
    let ok = 0, fail = 0;
    try {
      for (;;) {
        const job = jobsRef.current.find((j) => j.state === 'queued'); if (!job) break;
        setJob(job.id, { state: 'running' });
        const p = await freshProject(job.projectId);
        const tk = p?.tracks?.find((x) => x.id === job.trackId);
        if (!tk) { setJob(job.id, { state: 'error', error: 'track or album was deleted', at: Date.now() }); fail++; continue; }
        try {
          if (!(await canWriteQuietly(dir))) throw new Error(t('Backup folder is locked — click the folder chip to unlock, then retry.'));
          const folder = async () => { const now = await freshProject(p.id); if (!now) throw new Error(t('album was deleted')); return albumFolderPath(now, groupsRef.current); };
          const save = async (title, clipId, blob, ext = extOf(blob.type, tk.fileName)) => { const name = `${sanitizeFilename(title || 'Track')}_${clipId.slice(-5)}.${ext}`; await writeToDir(dir, `${await folder()}/${name}`, blob); return name; };
          // House session ledger (standard 25): one 'compose' row per finished generation; the id keeps a retry from counting twice.
          const portal = (id) => { try { window.appFont?.logSession?.({ kind: 'compose', amount: 1, id }); } catch { /* ledger is best-effort */ } };
          let twin = null, partial = '';
          const qcOf = async (blob, expectSec) => { try { const ab = await decodeBlob(blob); const ch = [ab.getChannelData(0), ...(ab.numberOfChannels > 1 ? [ab.getChannelData(1)] : [])]; const m = qcMetrics(ch, ab.sampleRate); return { ...qcGrade(m, expectSec), ...m }; } catch { return null; } };
          // A new take becomes the track's audio; whatever was there is kept as a take.
          const adopt = (take) => updateProjectById(p.id, (pp) => ({ ...pp, tracks: (pp.tracks || []).map((x) => (x.id !== tk.id ? x : { ...x, ...takeToRep(take), status: 'ready', error: '', takes: [...(x.takes || []), ...(x.clipId ? [repAsTake(x)] : [])] })) }));
          if (job.kind === 'stems') {
            setJob(job.id, { note: t('separating stems…') });
            const src = await getClip(tk.clipId); if (!src) throw new Error(t('audio not found'));
            const files = await separateStems(src, job.variation || 'six_stems_v1', apiKey, tk.backupFile || 'song.mp3');
            const sub = `stems/${sanitizeFilename(tk.title || 'Track')}_${(tk.clipId || '').slice(-5)}`;
            const stems = [];
            for (const f of files) {
              const clipId = uid('clip_'); await putClip(clipId, f.blob);
              const file = `${sub}/${sanitizeFilename(f.name.replace(/\.[^.]+$/, ''))}.${extOf(f.blob.type, f.name)}`;
              await writeToDir(dir, `${await folder()}/${file}`, f.blob);
              stems.push({ name: f.name.replace(/\.[^.]+$/, ''), clipId, file, durationMs: await clipDurationMs(f.blob), mime: f.blob.type, sizeBytes: f.blob.size });
            }
            for (const old of tk.stems || []) if (old.clipId) await deleteClip(old.clipId);
            await patchTrack(p.id, tk.id, { stems });
          } else if (job.kind === 'video') {
            await patchTrack(p.id, tk.id, { status: 'gen' });
            const v = job.video || {};
            const { blob, songId } = await videoToMusic({ videos: job.videos || [], description: tk.prompt || '', tags: v.tags || [], model: musicModelFor(tk), addSfx: !!v.addSfx, useAudioRef: !!v.useAudioRef }, apiKey);
            portal(`${job.id}:${Date.now()}`);
            const clipId = uid('clip_'); await putClip(clipId, blob);
            const durationMs = await clipDurationMs(blob);
            await adopt({ id: uid('k_'), clipId, durationMs, sizeBytes: blob.size, mime: blob.type, backupFile: await save(tk.title, clipId, blob), songId, qc: await qcOf(blob, 0), at: Date.now(), model: musicModelFor(tk), meta: { title: '', description: `scored from ${(job.videos || []).map((x) => x.name).join(', ')}`, genres: [], languages: [] } });
          } else if (tk.type === 'sfx') {
            await patchTrack(p.id, tk.id, { status: 'gen' });
            const blob = await soundEffect({ text: tk.text, durationSec: tk.sfxDuration || null, loop: !!tk.loop, promptInfluence: tk.promptInfluence ?? 0.3, model: tk.sfxModel || SFX_MODELS[0].id }, apiKey);
            portal(`${job.id}:${Date.now()}`);
            const clipId = uid('clip_'); await putClip(clipId, blob);
            await adopt({ id: uid('k_'), clipId, durationMs: await clipDurationMs(blob), sizeBytes: blob.size, mime: blob.type, backupFile: await save(tk.title, clipId, blob), qc: await qcOf(blob, 0), at: Date.now(), model: tk.sfxModel || SFX_MODELS[0].id });
          } else if (tk.type === 'music') {
            // Takes: N generations (each its own seed), quality-checked; the best becomes the track,
            // the rest — and the previous audio, if any — stack under it. Nothing is overwritten.
            const n = job.plan ? 1 : Math.max(1, Math.min(4, tk.takesN || prefs.takes || 1));
            // Every take is filed under the track the moment it exists, so one that was paid for is
            // never lost when a later one fails (or the page is closed half-way).
            const g = job.plan ? null : songVendor(tk); // a section redo is ElevenLabs' own
            const model = g ? g.model.id : musicModelFor(tk), takes = [];
            let failed = null;
            for (let i = 0; i < n && !failed; i++) {
              try {
                setJob(job.id, { note: n > 1 ? t('take {i} of {n}', { i: i + 1, n }) : '' });
                await patchTrack(p.id, tk.id, { status: 'gen' });
                const seed = tk.lockSeed && Number.isInteger(tk.seed) && i === 0 ? tk.seed : Math.floor(Math.random() * 2147483647);
                const body = g ? { music_length_ms: tk.lengthMs || 60000 } : composeBody(tk, { model, seed, phonetic: tk.phonetic ?? !!prefs.phoneticNames, c2pa: !!prefs.c2pa, finetuneId: tk.finetuneId || '', finetuneStrength: tk.finetuneStrength ?? 1, plan: job.plan || null });
                // Written before the request leaves: a reply lost to a reload is paid for but never seen.
                if (g?.key !== 'fal') await setSetting('inFlight', { title: tk.title || '', vendor: g ? g.service : 'ElevenLabs', at: Date.now() }); // fal saves its own job and resumes it
                const { blob, songId, meta } = await (g ? g.compose(tk, getKeys()[g.key], { projectId: job.projectId, trackId: tk.id }) : composeDetailed(body, apiKey)).finally(() => setSetting('inFlight', null));
                portal(`${job.id}:${Date.now()}`);
                const clipId = uid('clip_'); await putClip(clipId, blob);
                const durationMs = await clipDurationMs(blob);
                const qc = await qcOf(blob, (body.music_length_ms || planMs(body.composition_plan)) / 1000);
                const sm = meta.song_metadata || {};
                const title = (!tk.title || /^Track \d+$/.test(tk.title)) && sm.title ? sm.title : tk.title;
                const backupFile = await save(title, clipId, blob).catch(() => null); // the audio is kept in the app even if the folder write fails
                const lrc = meta.words_timestamps?.length ? lrcFromWords(meta.words_timestamps, { title, artist: p.artist || '', album: p.title || '' }) : '';
                if (lrc && backupFile) await writeToDir(dir, `${await folder()}/${backupFile.replace(/\.[^.]+$/, '')}.lrc`, new Blob([lrc], { type: 'text/plain' })).catch(() => {});
                const take = { id: uid('k_'), clipId, durationMs, sizeBytes: blob.size, mime: blob.type, backupFile, seed: body.seed, songId, qc, at: Date.now(), vendor: g ? g.key : '', lrc, words: meta.words_timestamps?.length ? meta.words_timestamps : null, plan: toChunks(meta.composition_plan), meta: { title: sm.title || '', description: sm.description || '', genres: sm.genres || [], languages: sm.languages || [], explicit: !!sm.is_explicit }, model };
                takes.push(take);
                await updateProjectById(p.id, (pp) => ({ ...pp, tracks: (pp.tracks || []).map((x) => (x.id === tk.id ? { ...x, takes: [...(x.takes || []), take] } : x)) }));
              } catch (e) { failed = e; }
            }
            if (!takes.length) throw failed;
            // The best of what was made becomes the track's audio; what was there before stays as a take.
            const best = job.plan ? takes[0] : takes.reduce((x, y) => ((y.qc?.score ?? -1) > (x.qc?.score ?? -1) ? y : x));
            await updateProjectById(p.id, (pp) => ({ ...pp, tracks: (pp.tracks || []).map((x) => {
              if (x.id !== tk.id) return x;
              const title = (!x.title || /^Track \d+$/.test(x.title)) && best.meta.title ? best.meta.title : x.title;
              return { ...x, ...takeToRep(best), title, status: 'ready', error: '', takes: [...(x.takes || []).filter((k) => k.id !== best.id), ...(x.clipId ? [repAsTake(x)] : [])] };
            }) }));
            if (failed) partial = t('{done} of {n} takes were made, then: {error}', { done: takes.length, n, error: failed.message || String(failed) });
          } else if (tk.type !== 'dialog') {
            throw new Error(t('This kind of track ({type}) cannot be generated', { type: String(tk.type) })); // never fall through to paid speech
          } else {
            const k = trackKey(tk);
            twin = k && p.tracks.find((x) => x.id !== tk.id && x.clipId && trackKey(x) === k);
            let blob = twin ? await getClip(twin.clipId) : null;
            if (!blob) { await patchTrack(p.id, tk.id, { status: 'gen' }); blob = await tts({ text: tk.text, voiceId: tk.voiceId, model: tk.ttsModel, apiKey }); portal(`${job.id}:${Date.now()}`); }
            const clipId = tk.clipId || uid('clip_'); // a regenerated line overwrites its own clip + file (same name)
            await putClip(clipId, blob);
            const durationMs = await clipDurationMs(blob);
            const backupFile = await save(tk.title, clipId, blob);
            await patchTrack(p.id, tk.id, { status: 'ready', clipId, durationMs, sizeBytes: blob.size, mime: blob.type, error: '', backupFile });
          }
          const saved = await freshProject(p.id); if (saved) writeSkeleton(saved);
          if (partial) { setJob(job.id, { state: 'error', error: partial, at: Date.now(), note: '' }); fail++; }
          else { setJob(job.id, { state: twin ? 'reused' : 'done', at: Date.now(), note: '' }); ok++; }
        } catch (e) {
          if (job.kind !== 'stems') await patchTrack(p.id, tk.id, { status: 'error', error: e.message || String(e) });
          setJob(job.id, { state: 'error', error: e.message || String(e), at: Date.now() }); fail++;
        }
      }
    } finally {
      runningRef.current = false;
      if (ok + fail > 1) {
        toast(t('✦ Generation queue done — {ok} ready{value}', { ok: ok, value: fail ? t(', {fail} failed', { fail: fail }) : '' }));
        try { if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('Music Studio', { body: `Generation queue done — ${ok} ready${fail ? `, ${fail} failed` : ''}` }); } catch { /* */ }
      }
    }
  }
  // Takes: delete some (clip + file + synced lyrics); the take in use is never among them.
  async function deleteTakes(tk, ids) {
    const kill = (tk.takes || []).filter((k) => ids.includes(k.id));
    for (const k of kill) {
      if (k.clipId) await deleteClip(k.clipId);
      if (dir && k.backupFile) for (const f of [k.backupFile, k.backupFile.replace(/\.[^.]+$/, '.lrc')]) await fsOp((d) => removeFromDir(d, `${albumPath(activeRef.current)}/${f}`));
    }
    await patchTrack(activeRef.current.id, tk.id, { takes: (tk.takes || []).filter((k) => !ids.includes(k.id)) });
    toast(t.n('🗑 {n} take deleted', '🗑 {n} takes deleted', kill.length));
  }
  // Redo one section: keep the song outside the range (ElevenLabs reuses the stored audio) and
  // regenerate only the middle. Needs the song stored at ElevenLabs — older audio is uploaded first.
  async function inpaintTrack(tk, { from, to, text, styles }) {
    const projectId = activeRef.current?.id; if (!projectId) return;
    try {
      let songId = tk.songId;
      if (!songId) {
        toast(t('⇪ Uploading the current audio to ElevenLabs…'));
        const blob = await getClip(tk.clipId); if (!blob) throw new Error(t('audio not found'));
        songId = (await uploadSong(blob, { withTimestamps: false, name: tk.backupFile || 'song.mp3' }, apiKey)).songId;
        await patchTrack(projectId, tk.id, { songId });
      }
      const plan = inpaintPlan(songId, tk.durationMs, from * 1000, to * 1000, { text: text || '', positive_styles: String(styles || '').split(',').map((x) => x.trim()).filter(Boolean), negative_styles: [], context_adherence: 'high' });
      enqueue(projectId, [tk.id], { plan });
    } catch (e) { toast(t('Redo failed: {error}', { error: e.message || e }), 'error'); }
  }
  // 🎧 New tracks from an existing song's reverse-engineered plan (see FromSong).
  async function createFromSong(o) {
    const projectId = activeRef.current?.id; if (!projectId) return;
    setWizBusy(t('Adding…'));
    try {
      const base = o.analysis.plan || { chunks: [] };
      const srcMs = await clipDurationMs(o.file);
      const cond = (plan) => (o.soundAlike && plan.chunks.length ? { chunks: plan.chunks.map((c, i) => (i === 0 && !c.song_id ? { ...c, conditioning_ref: { song_id: o.analysis.songId, range: { start_ms: 0, end_ms: Math.min(srcMs || 60000, 60000) } }, condition_strength: o.strength } : c)) } : plan);
      const name = o.file.name.replace(/\.[^.]+$/, '');
      const mk = (title, plan) => ({ id: uid('t_'), type: 'music', title, prompt: [...new Set(plan.chunks.flatMap((c) => c.positive_styles || []))].slice(0, 12).join(', '), lyrics: o.lyrics || '', usePlan: true, plan: cond(plan), respectDurations: true, lengthMs: Math.max(3000, planMs(plan)) || 60000, ...newTrackModel(prefs), instrumental: !o.lyrics, status: 'idle', gain: 1, sourceRef: { file: o.file.name, songId: o.analysis.songId } });
      const add = [];
      if (o.recreate) add.push(mk(`${name} (recreated)`, base));
      for (let k = 1; k <= (o.siblings || 0); k++) {
        setWizBusy(t('Planning sibling {k}/{siblings}…', { k: k, siblings: o.siblings }));
        const prompt = `A new original song in the same style, instrumentation, tempo, structure and mood as the source plan, with a different melody${o.lyrics ? ' and new lyrics on a related theme' : ''}. ${o.direction || ''} Variation ${k} of ${o.siblings}: make it distinct from the others.`;
        let plan = base;
        try { plan = (await draftPlan({ prompt, lengthMs: planMs(base) || null, model: musicModelFor({}), source: { chunks: base.chunks.filter((c) => !c.song_id) } }, apiKey)) || base; } catch (e) { toast(t('Sibling plan failed, using the source plan: {error}', { error: e.message || e }), 'error'); }
        add.push({ ...mk(`${name} — sibling ${k}`, plan), lyrics: '' });
      }
      await updateProjectById(projectId, (pp) => ({ ...pp, tracks: [...(pp.tracks || []), ...add] }));
      if (o.addOriginal) { await uploadTracks(projectId, [o.file]); }
      const saved = await freshProject(projectId); if (saved) writeSkeleton(saved);
      setModal(null);
      toast(t('🎧 Added {value} track(s) from “{name}”', { value: add.length + (o.addOriginal ? 1 : 0), name: name }));
      if (o.generate && add.length) enqueue(projectId, add.map((tk) => tk.id));
    } catch (e) { toast(t('From song failed: {error}', { error: e.message || e }), 'error'); }
    setWizBusy('');
  }
  // 🎬 A music track scored from video clips (videos live only in the queue job).
  async function createFromVideo(o) {
    const projectId = activeRef.current?.id; if (!projectId) return;
    const tk = { id: uid('t_'), type: 'music', title: o.videos[0].name.replace(/\.[^.]+$/, '') + ' (score)', prompt: [o.description, o.tags.join(', ')].filter(Boolean).join(' — '), lengthMs: 60000, ...newTrackModel(prefs), instrumental: true, status: 'idle', gain: 1 };
    await updateProjectById(projectId, (pp) => ({ ...pp, tracks: [...(pp.tracks || []), tk] }));
    setModal(null);
    enqueue(projectId, [tk.id], { kind: 'video', videos: o.videos, video: { tags: o.tags, addSfx: o.addSfx, useAudioRef: o.useAudioRef } });
  }
  const activeJobs = jobs.filter((j) => j.state === 'queued' || j.state === 'running');

  async function exportData() {
    try { const bundle = await exportAllData(); download(new Blob([JSON.stringify(bundle)], { type: 'application/json' }), `musicstudio-backup-${new Date().toISOString().slice(0, 10)}.json`); toast(t('💾 Backup downloaded')); }
    catch (e) { toast(t('Backup failed: {error}', { error: e.message || e }), 'error'); }
  }
  async function importData() {
    const [f] = await pickFile('application/json,.json'); if (!f) return;
    if (!(await ask.confirm(t('Restore REPLACES current albums, groups, playlists, attachments and settings. Audio recovers from your backup folder (🔎 Scan folder). Continue?'), { title: t('Restore a backup'), ok: t('Restore'), danger: true }))) return;
    try { await importAllData(JSON.parse(await f.text())); location.reload(); }
    catch (e) { toast(t('Restore failed: {error}', { error: e.message || e }), 'error'); }
  }

  const trackInfo = useMemo(() => { const m = new Map(); for (const p of projects) for (const tk of p.tracks || []) m.set(tk.id, { title: tk.title, album: p.title || 'Album', artist: p.artist || '', albumId: p.id, track: tk }); return m; }, [projects]);
  const infoOf = useCallback((id) => trackInfo.get(id), [trackInfo]);
  const albumOfTrack = useCallback((id) => trackInfo.get(id)?.albumId, [trackInfo]);
  const busyAlbums = useMemo(() => new Set(jobs.filter((j) => j.state === 'queued' || j.state === 'running').map((j) => j.projectId)), [jobs]);
  // Leaving while songs are being made drops the queue — and what is mid-flight is already paid for.
  const working = busyAlbums.size > 0;
  useEffect(() => {
    if (!working) return;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [working]);
  const groupView = groupViewId ? groups.find((g) => g.id === groupViewId) : null;
  const playlist = playlistId ? playlists.find((p) => p.id === playlistId) : null;

  // What the sidebar can do, on one object that keeps its identity (its rows are memoized).
  const act = useRef({}).current;
  Object.assign(act, {
    open: (id) => go('album', id), selectGroup: (g) => go('group', g.id), selectPlaylist: (pl) => go('playlist', pl.id),
    newAlbum, newGroup, newPlaylist, renameGroup, renameAlbum, renamePlaylist, move: moveItem, duplicateAlbum,
    deleteAlbum: removeAlbum, deleteGroup: removeGroup, deletePlaylist: removePlaylist, copyAlbumPath, copyGroupPath,
  });
  // A new place starts at its top, and the browser tab says where you are.
  const where = showCloud ? 'cloud' : showLibrary ? 'library' : playlist ? 'pl:' + playlist.id : groupView ? 'g:' + groupView.id : active ? 'a:' + active.id : '';
  useLayoutEffect(() => { document.querySelector('.main')?.scrollTo(0, 0); }, [where]);
  const placeName = showCloud ? t('Cloud') : showLibrary ? t('Library') : playlist ? playlist.name : groupView ? groupView.name : active ? active.title : '';
  useEffect(() => { document.title = placeName ? `${placeName} · ${APP_TITLE}` : APP_TITLE; }, [placeName]);
  const moreMenu = (at) => openMenu(at, [
    { icon: '🗂', label: t('Reorganize…'), title: t('Move many groups/albums at once, or sort albums into groups by genre/year/artist'), run: () => setModal('reorg') },
    { icon: '⟳', label: t('Import from folder…'), disabled: !dir, title: t('Scan the folder for groups/albums created on disk (e.g. by a Claude Code session)'), run: () => setModal('import') },
    { icon: '📱', label: t('Sync to device…'), disabled: !pubDir, title: pubDir ? t('Choose which albums are synced to {name} (your device folder)', { name: pubDir.name }) : t('Set a publish folder in Settings first'), run: () => setModal('sync') },
    '-',
    { checked: watch, label: t('Watch the folder for changes'), disabled: !dir, title: t('Auto-reload album.json when an external editor (e.g. a Claude Code session) changes it'), run: () => setWatch((w) => !w) },
    '-',
    { icon: '⌨', label: t('Keyboard shortcuts'), hint: '?', run: () => setModal('keys') },
  ]);

  return (
    <>
      <div className="topbar">
        <h1><button className="link" onClick={() => go('home')} title={t('Start screen — the albums you edited last')}><span className="logo">◈</span>{' '}{t('Music Studio')}</button></h1>
        <span className="dim tagline">{t('ElevenLabs album builder')}</span>
        <div className="spacer" />
        {!apiKey && <button className="folder-chip warn" onClick={() => setModal('settings')} title={t('Add your ElevenLabs API key in Settings')}>{t('⚠ No API key')}</button>}
        {dir
          ? <button className="folder-chip" onClick={() => setModal('settings')} title={t('Connected backup folder — click to change')}>📁 {dir.name}</button>
          : <button className="folder-chip warn" onClick={() => setModal('settings')} title={t('No backup folder — click to connect')}>{t('⚠ Connect folder')}</button>}
        <button onClick={() => (showLibrary ? go(backTo.current.view, backTo.current.id) : go('library'))} className={showLibrary ? 'primary' : ''} aria-pressed={showLibrary} title={t('Every song in one searchable, sortable table, with library stats')}>{t('📊 Library')}</button>
        <button onClick={() => setModal('build')} title={t('Build an album from pasted prompts, prompt files and/or audio files — paired up by title')}>{t('🧩 Build album')}</button>
        <button onClick={() => setModal('cowork')} title={t('Hand your albums and prompts to an AI agent through a folder, and read its notes back')}>{t('🤝 Cowork')}</button>
        <button onClick={() => (showCloud ? go(backTo.current.view, backTo.current.id) : go('cloud'))} className={showCloud ? 'primary' : ''} aria-pressed={showCloud} title={t('Browse the desktop library published to Google Drive and choose what syncs to your phone')}>{t('☁ Cloud')}{requests && pubDir && requestsPending(requests, 0) ? ' •' : ''}</button>
        {jobs.length > 0 && <button onClick={() => setModal('queue')} className={activeJobs.length ? 'primary' : ''} title={t('Generation queue — runs in the background while you browse')}>{activeJobs.length ? t('✦ Generating {value}/{count}', { value: jobs.filter((j) => j.state !== 'queued' && j.state !== 'running' && j.state !== 'cancelled').length + 1, count: jobs.filter((j) => j.state !== 'cancelled').length }) : t('✦ Queue')}</button>}
        <button onClick={() => setModal('dashboard')} className="spend-btn" title={poolTitle(credits)}>{t('💲 Spend')}{credits?.limit > 0 && <span className="pool" style={{ '--pct': `${Math.min(100, (credits.used / credits.limit) * 100)}%`, '--c': poolColor(credits) }} />}
        </button>
        <button onClick={(e) => moreMenu(e.currentTarget)} aria-haspopup="menu" title={t('Reorganize, import from the folder, device sync, keyboard shortcuts')}>{t('More ▾')}</button>
        {/* house standard: the signed-in Google picture, always visible; click opens Settings */}
        {createElement('app-account')}
        <button onClick={() => setModal('settings')}>{t('⚙ Settings')}</button>
      </div>

      <div className={`app${showCloud || showLibrary ? ' solo' : ''}`} style={{ gridTemplateColumns: `${sidebarW}px 6px 1fr` }}>
        <div className="sidebar">
          <Sidebar groups={groups} projects={projects} playlists={playlists} activeId={active?.id} activeGroupId={groupViewId} activePlaylistId={playlistId}
            expanded={expanded} onExpanded={setExpanded} busy={busyAlbums} albumOfTrack={albumOfTrack} act={act} />
        </div>

        <div className="divider" onMouseDown={startResize} title={t('Drag to resize')} />

        <div className="main">
          {showCloud
            ? <CloudLibrary catalog={catalog} requests={requests} busy={cloudBusy} isDesktop={!!pubDir}
                onSave={saveCloudRequest} onRefresh={() => (drive ? pullCloud() : connectDrive())} />
            : showLibrary
            ? <Library projects={projects} groups={groups} onOpenAlbum={openAlbum} onPatch={patchTracks} onGenerate={(b) => enqueueBatches(b)} playlists={playlists} onAddToPlaylist={addTracksToPlaylist} />
            : playlist
            ? <PlaylistView playlist={playlist} projects={projects} groups={groups} onChange={changePlaylist} onDelete={() => removePlaylist(playlist)} onOpenAlbum={openAlbum}
                onRename={async () => { const name = await ask.prompt(t('Playlist name'), playlist.name, { title: t('Rename playlist'), ok: t('Rename') }); if (name != null) renamePlaylist(playlist, name.trim()); }} />
            : groupView
            ? <GroupView group={groupView} groups={groups} projects={projects} onOpenAlbum={openAlbum} onCopyPath={() => copyGroupPath(groupView)} onChangeGroup={(up) => changeGroup(groupView, up)} onAttachments={() => { setAttGroupId(groupView.id); setModal('attachments'); }} />
            : active
            ? <Editor key={active.id} project={active} apiKey={apiKey} prefs={prefs} voices={voices} ttsModels={ttsModels} backupReady={!!dir}
                group={groups.find((g) => g.id === active.parentId)} onTheme={setGroupTheme} coverUrl={coverUrl}
                updateProject={updateProject} updateAlbum={updateProjectById} backupClip={backupClip} writeSkeleton={writeSkeleton}
                onSetCover={setCover} onClearCover={clearCover} onDuplicateAlbum={() => duplicateAlbum(active)} onCopyPath={() => copyAlbumPath(active)}
                onExport={() => setModal('export')} onPostKit={() => setModal('postkit')} onMetadata={() => setModal('metadata')} onAttachments={() => { setAttGroupId(null); setModal('attachments'); }} onLoadSkeleton={loadSkeleton} onScanFolder={scanAlbumFolder} onListAlbumAudio={listAlbumAudio} onLinkFile={linkTrackFile} onGenerate={(ids) => enqueue(active.id, ids)} onUpload={(files) => uploadTracks(active.id, files)} onDeleteTakes={deleteTakes} onInpaint={inpaintTrack} finetunes={finetunes} onFromSong={() => setModal('fromSong')} onFromVideo={() => setModal('fromVideo')} onStems={(tk, variation) => enqueue(active.id, [tk.id], { kind: 'stems', variation })} queued={activeJobs.filter((j) => j.projectId === active.id).length}
                playlists={playlists} onAddToPlaylist={addTracksToPlaylist} onPublish={() => publishOne(active)} publishName={pubDir?.name}
                onRename={(v) => renameAlbum(active, v)} onRemoveTracks={removeTracks} focusTitle={edNav?.id === active.id && edNav.rename} focusTrack={edNav?.id === active.id ? edNav.track : null}
                allOpen={allOpen} onAllOpen={(v) => { setAllOpen(v); setSetting('editorAllOpen', v).catch(() => {}); }} />
            : <Home projects={projects} groups={groups} apiKey={apiKey} dir={dir} onOpen={openAlbum} onSettings={() => setModal('settings')} />}
        </div>
      </div>

      {modal === 'settings' && (
        <Settings finetunes={finetunes} projects={projects} onRefreshFinetunes={loadFinetunes} onCreateFinetune={makeFinetune} apiKey={apiKey} prefs={prefs} voices={voices} ttsModels={ttsModels} backupName={dir?.name} publishName={pubDir?.name}
          onClose={() => setModal(null)} onVoices={setVoices}
          onSave={async (k, p) => { setKey('elevenlabs', k); await setSetting('prefs', p); setApiKey(k); setPrefs(p); setModal(null); if (k && !voices.length) listVoices(k).then(setVoices).catch(() => {}); if (k) listTtsModels(k).then((m) => m.length && setTtsModels(m)).catch(() => {}); }}
          onPickBackup={pickBackup} onClearBackup={dropBackup} onPickPublish={pickPublish} onClearPublish={dropPublish} onManageSync={() => setModal('sync')} onExportData={exportData} onImportData={importData}
          driveOn={drive} driveEmail={driveProfile()?.email} drivePicture={driveProfile()?.picture} driveAvailable={cloudAvailable()} cloudBusy={cloudBusy}
          onConnectDrive={async () => { await setSetting('driveOn', true); connectDrive(); }}
          onDisconnectDrive={async () => { await setSetting('driveOn', false); disconnectDrive(); }}
          onPushCatalog={async () => { setCloudBusy(t('Pushing…')); try { const c = await pushCatalog(); toast(t('☁ Published {count} albums to Drive', { count: c.albums.length })); } catch (e) { toast(t('Push failed: {error}', { error: e.message || e }), 'error'); } setCloudBusy(''); }} />
      )}
      <PlayerBar info={infoOf} onOpenAlbum={openAlbum} />
      {modal === 'fromSong' && active && <FromSong apiKey={apiKey} busy={wizBusy} onCreate={createFromSong} onClose={() => setModal(null)} />}
      {modal === 'fromVideo' && active && <FromVideo onCreate={createFromVideo} onClose={() => setModal(null)} />}
      {modal === 'queue' && <GenQueue jobs={jobs} onCancel={cancelJob} onRetry={(j) => enqueue(j.projectId, [j.trackId], { kind: j.kind, variation: j.variation, plan: j.plan, videos: j.videos, video: j.video })} onClear={() => setJobsBoth((js) => js.filter((j) => j.state === 'queued' || j.state === 'running'))} onOpenAlbum={(id) => { setModal(null); go('album', id); }} onClose={() => setModal(null)} />}
      {modal === 'dashboard' && <Dashboard credits={credits} onClose={() => setModal(null)} />}
      {modal === 'cowork' && <Cowork projects={projects} groups={groups} onClose={() => setModal(null)} onDirector={applyDirector} />}
      {modal === 'build' && <BuildAlbum groups={groups} busy={wizBusy} onCreate={buildAlbum} onClose={() => setModal(null)} />}
      {modal === 'reorg' && <Reorganize groups={groups} projects={projects} busy={wizBusy} onApply={applyRearrange} onClose={() => setModal(null)} />}
      {modal === 'sync' && pubDir && <DeviceSync projects={projects} groups={groups} syncMap={syncMap} deviceName={pubDir.name} busy={syncBusy} onApply={applySync} onClose={() => setModal(null)} />}
      {modal === 'export' && active && <Export project={active} backupDir={dir} backupName={dir?.name} albumDir={albumPath(active)} gapMs={prefs.gapMs} onClose={() => setModal(null)} />}
      {modal === 'postkit' && active && <PostKit project={active} backupDir={dir} backupName={dir?.name} albumDir={albumPath(active)} onClose={() => setModal(null)} />}
      {modal === 'metadata' && active && <Metadata project={active} onChange={updateProject} onClose={() => { setModal(null); writeSkeleton(); }} />}
      {modal === 'attachments' && (attGroupId ? groups.some((g) => g.id === attGroupId) : active) && <Attachments project={attGroupId ? groups.find((g) => g.id === attGroupId) : active} title={attGroupId ? t('Group attachments — {name}', { name: groups.find((g) => g.id === attGroupId)?.name }) : t('Album attachments')} where={attGroupId ? 'group' : 'album'} onAddNote={addNote} onAddFiles={addFiles} onDelete={removeAttachment} onDownload={downloadAttachment} onClose={() => setModal(null)} />}
      {modal === 'import' && dir && (
        <Import ignored={ignored} onClose={() => setModal(null)}
          onScan={() => scanAlbums(dir, [])}
          onApply={async (ignoreArr) => { setIgnored(ignoreArr); await setSetting('ignoredFolders', ignoreArr); const r = await importFromFolder(false, { ignored: ignoreArr }); toast(t('Imported {groups} group(s) and {albums} album(s); updated {value} album(s) edited on disk.', { groups: r.groups, albums: r.albums, value: r.refreshed || 0 })); }} />
      )}
      {modal === 'keys' && (
        <Dialog title={t('Keyboard shortcuts')} onClose={() => setModal(null)} width={540} footer={<button className="primary" onClick={() => setModal(null)}>{t('Close')}</button>}>
          <div className="keys">
            <h3>{t('Anywhere')}</h3>
            <kbd>/</kbd><span>{t('Search albums and songs')}</span>
            <kbd>?</kbd><span>{t('Show this list')}</span>
            <kbd>{t('Space')}</kbd><span>{t('Play or pause')}</span>
            <kbd>← →</kbd><span>{t('Previous or next song')}</span>
            <kbd>Alt ←</kbd><span>{t('Back to where you were')}</span>
            <kbd>Esc</kbd><span>{t('Close a window or a menu')}</span>
            <h3>{t('Library tree')}</h3>
            <kbd>↑ ↓ ← →</kbd><span>{t('Walk the groups and albums; open or close a group')}</span>
            <kbd>{t('Enter')}</kbd><span>{t('Open')}</span>
            <kbd>F2</kbd><span>{t('Rename')}</span>
            <kbd>Del</kbd><span>{t('Delete')}</span>
            <h3>{t('Track list — click a track’s row first')}</h3>
            <kbd>↑ ↓</kbd><span>{t('Previous or next track')}</span>
            <kbd>{t('Enter')}</kbd><span>{t('Open or close the track')}</span>
            <kbd>{t('Space')}</kbd><span>{t('Play or pause the track')}</span>
            <kbd>Alt ↑ ↓</kbd><span>{t('Move the track up or down')}</span>
            <kbd>Ctrl A</kbd><span>{t('Select all tracks')}</span>
            <kbd>{t('Shift + click')}</kbd><span>{t('Select a range of tracks')}</span>
            <kbd>Del</kbd><span>{t('Delete the track, or the selected ones (can be undone)')}</span>
          </div>
        </Dialog>
      )}
      {/* Last, so it sits over whatever else is open — it is the one that spends money. */}
      {spendAsk && <ConfirmSpend ask={spendAsk} onCancel={() => setSpendAsk(null)}
        onConfirm={async (dontAsk) => { const a = spendAsk; setSpendAsk(null); if (dontAsk) { const np = { ...prefs, confirmSpend: false }; setPrefs(np); await setSetting('prefs', np); } enqueueBatches(a.batches, { ...a.opts, confirmed: true }); }} />}
      <UiHost />
    </>
  );
}

// The start screen: what is still to set up, and the albums worked on last (the sidebar lists by name).
function Home({ projects, groups, apiKey, dir, onOpen, onSettings }) {
  const recent = [...projects].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 8);
  return (
    <div className="home">
      {(!apiKey || !dir) && (
        <div className="empty">
          {!apiKey ? t('Add your ElevenLabs API key in Settings, and set a backup folder (outside the app) before generating.') : t('Set a backup folder (outside the app) before generating.')}
          <div style={{ marginTop: 12 }}><button className="primary" onClick={onSettings}>{t('⚙ Settings')}</button></div>
        </div>
      )}
      {recent.length > 0 && <div className="section">{t('Recently edited')}</div>}
      {recent.map((a) => {
        const gaps = (a.tracks || []).filter(isGap).length, where = groups.find((g) => g.id === a.parentId);
        return (
          <button key={a.id} className="home-row" onClick={() => onOpen(a.id)}>
            <span aria-hidden="true">🎵</span>
            <span className="grow ell"><b>{a.title || t('Untitled')}</b>{where && <span className="dim"> — {where.name}</span>}</span>
            {gaps > 0 && <span className="tree-warn" title={t.n('{n} song still to generate', '{n} songs still to generate', gaps)}>{gaps}⚡</span>}
            <span className="dim">{t.n('{n} track', '{n} tracks', (a.tracks || []).length)}</span>
            <span className="dim home-when">{fmtDateTime(a.updatedAt)}</span>
          </button>
        );
      })}
      {!projects.length && <div className="empty" style={{ marginTop: 16 }}>{groups.length ? t('Add an album with a group’s ＋♪ button on the left.') : t('Create a group on the left first — every album lives in a group.')}</div>}
    </div>
  );
}
