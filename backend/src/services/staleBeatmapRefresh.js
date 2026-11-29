const { getDatabase } = require('../db');
const { fetchBeatmaps, getCredentials, runWithApiPriority } = require('../osuApi');
const { refreshAndCacheBeatmapset } = require('../routes/beatmaps');
const { representativeBeatmapDifficulty } = require('../utils/requestUtils');
const { isBackupPending } = require('../utils/backupLock');
const { trackBackgroundTask } = require('../utils/backgroundTasks');

const SWEEP_INTERVAL_MS = 60_000;
const CHECK_INTERVAL_MS = 12 * 60 * 60_000;
const FULL_REFRESH_INTERVAL_MS = 14 * 24 * 60 * 60_000;
const RETRY_INTERVAL_MS = 15 * 60_000;
const BATCH_SIZE = 50;
const FULL_REFRESH_LIMIT = 2;
let timer;

function requiresFullRefresh(row, representative, remote, now) {
  const set = remote?.beatmapset;
  if (!set || Number(set.id ?? remote.beatmapset_id) !== row.beatmapset_id) return true;
  const updated = Date.parse(row.last_updated);
  return !Number.isFinite(updated) || now - updated >= FULL_REFRESH_INTERVAL_MS
    || String(set.status || '').toLowerCase() !== row.ranked_status.toLowerCase()
    || (set.last_updated || null) !== (row.osu_last_updated || null)
    || (set.ranked_date || null) !== (row.ranked_date || null)
    || Math.abs(Number(remote.difficulty_rating) - Number(representative?.stars)) >= 0.005;
}

async function refreshStaleBeatmaps(db, { now = Date.now(), fetchBatch = fetchBeatmaps, refresh = refreshAndCacheBeatmapset } = {}) {
  const rows = await db.all(`
    SELECT b.beatmapset_id, b.difficulties_json, b.ranked_status, b.ranked_date, b.osu_last_updated, b.last_updated
    FROM beatmap_cache b
    WHERE b.metadata_complete = 1
      AND lower(b.ranked_status) NOT IN ('ranked', 'graveyard')
      AND (b.metadata_check_after IS NULL OR b.metadata_check_after <= ?)
      AND EXISTS (
        SELECT 1 FROM requests r WHERE r.beatmapset_id = b.beatmapset_id
        AND r.request_status IN ('Considering', 'Accepted', 'Working')
      )
      AND NOT EXISTS (
        SELECT 1 FROM beatmap_metadata_sync s WHERE s.beatmapset_id = b.beatmapset_id
        AND s.status IN ('Pending', 'Processing')
      )
    ORDER BY COALESCE(b.metadata_check_after, ''), b.last_updated, b.beatmapset_id
    LIMIT ?
  `, new Date(now).toISOString(), BATCH_SIZE);
  if (!rows.length) return 0;

  const representatives = rows.map(row => representativeBeatmapDifficulty(row.difficulties_json));
  let failed = false;
  const beatmaps = await fetchBatch(representatives.map(diff => diff ? Number(diff.id) : null), {
    onBatchError: () => { failed = true; },
  });
  let fullRefreshes = 0;
  let updated = 0;
  for (const [index, row] of rows.entries()) {
    let checkedVersion = row.last_updated;
    let delay = failed ? RETRY_INTERVAL_MS : CHECK_INTERVAL_MS;
    if (!failed && requiresFullRefresh(row, representatives[index], beatmaps[index], now)) {
      if (fullRefreshes >= FULL_REFRESH_LIMIT || isBackupPending()) continue;
      fullRefreshes += 1;
      try {
        const result = await refresh(db, row.beatmapset_id, null, { expectedCacheUpdatedAt: row.last_updated });
        if (!result) continue;
        checkedVersion = result.last_updated;
        updated += 1;
      } catch (error) {
        console.warn('[metadata-refresh] Failed to refresh beatmapset', row.beatmapset_id, error.message);
        delay = RETRY_INTERVAL_MS;
      }
    }
    await db.run('UPDATE beatmap_cache SET metadata_check_after = ? WHERE beatmapset_id = ? AND last_updated IS ?',
      new Date(now + delay).toISOString(), row.beatmapset_id, checkedVersion);
  }
  return updated;
}

function startStaleBeatmapRefresh() {
  if (timer) return;
  const tick = async () => {
    try {
      if (isBackupPending()) return;
      await trackBackgroundTask(runWithApiPriority('background', async () => {
        const { client_id, client_secret } = await getCredentials();
        if (client_id && client_secret) await refreshStaleBeatmaps(await getDatabase());
      }));
    } catch (error) {
      console.warn('[metadata-refresh] Sweep failed:', error.message);
    } finally {
      timer = setTimeout(tick, SWEEP_INTERVAL_MS);
      timer.unref();
    }
  };
  timer = setTimeout(tick, SWEEP_INTERVAL_MS);
  timer.unref();
}

module.exports = { refreshStaleBeatmaps, startStaleBeatmapRefresh };
