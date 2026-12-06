import { t } from '../i18n.js';
// The cloud sync channel — the SMALL JSON side of the pipeline (catalog + requests), in the reader's
// private app folder. The audio never goes through here: it reaches the phone via the local publish
// folder + your desktop Drive/AutoSync client.
// Everything goes through font.js's appFont.cloud (house standard 1): one sign-in for every app, the
// vendor chosen once in the hub, and syncDoc's read-merge-write so no device overwrites newer data
// (standard 30). Forks on another origin set window.appGoogleClient before font.js loads.

export const CATALOG_FILE = 'musicstudio-catalog.json';   // each desktop's own rows
export const REQUEST_FILE = 'musicstudio-requests.json';  // phones' wishes, one record per album

const C = () => window.appFont?.cloud;
export const cloudAvailable = () => !!C();
export const driveProfile = () => window.appFont?.getAccount?.() || null;
export function driveDisconnect() { C()?.signOut?.(); }

// `silent` (boot / background poll) never opens the vendor's window.
export async function driveConnect({ silent = false } = {}) {
  if (!C()) throw new Error(t('Could not load Google sign-in.'));
  await C().signIn({ silent });
}

export async function driveDownloadJson(name) {
  const text = await C().read(name);
  if (text == null) return null;
  try { return window.appFont.parseJSON(text, 20e6); }
  catch { throw new Error(t('The {name} sync file is corrupt — re-push it from the desktop.', { name })); }
}

// Cheap change probe: one metadata query. null = the file doesn't exist yet.
export async function driveStat(name) { return (await C().stat(name))?.version ?? null; }

// Read the cloud copy first, merge, write only if something changed.
export const driveSync = (name, h) => C().syncDoc(name, h);
export const mergeRecords = (a, b) => C().mergeRecords(a, b);
