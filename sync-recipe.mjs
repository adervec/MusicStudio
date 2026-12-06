// sync-recipe.mjs — how the house two-device sync test (CoworkSyncHub/sync-check.mjs) drives this app.
// The test supplies a pretend cloud; the app exposes window.musicStudioSync for these three steps.
const ready = (page) => page.waitForFunction(() => !!window.musicStudioSync, null, { timeout: 20000 });

export async function signIn(page) { await ready(page); await page.evaluate(() => window.musicStudioSync.connect()); }

// one small change that syncs: this device asks for an album named after the tag
export async function edit(page, tag) { await ready(page); await page.evaluate((id) => window.musicStudioSync.want('sync-' + id), tag); }

export async function has(page, tag) { await ready(page); return page.evaluate((id) => window.musicStudioSync.wants('sync-' + id), tag); }
