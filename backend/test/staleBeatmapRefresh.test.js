const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/utils/sqliteAdapter');
const { refreshStaleBeatmaps } = require('../src/services/staleBeatmapRefresh');
const { metadataChangesSince, noteMetadataChange, resetMetadataChanges } = require('../src/services/metadataChanges');

async function fixture(t) {
  const db = await open({ filename: ':memory:' });
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE requests (id INTEGER, beatmapset_id INTEGER, request_status TEXT);
    CREATE TABLE beatmap_cache (
      beatmapset_id INTEGER, ranked_status TEXT, ranked_date TEXT, osu_last_updated TEXT,
      last_updated TEXT, metadata_complete INTEGER, difficulties_json TEXT, metadata_check_after TEXT
    );
    CREATE TABLE beatmap_metadata_sync (beatmapset_id INTEGER, status TEXT);
    INSERT INTO requests VALUES (1, 1, 'Working'), (2, 1, 'Accepted'), (3, 2, 'Working'),
      (4, 3, 'Completed'), (5, 4, 'Considering'), (6, 5, 'Accepted'), (7, 6, 'Working');
    INSERT INTO beatmap_metadata_sync VALUES (6, 'Pending');
  `);
  for (let id = 1; id <= 6; id += 1) {
    await db.run('INSERT INTO beatmap_cache VALUES (?, ?, NULL, NULL, ?, 1, ?, NULL)', id,
      id === 2 ? 'Ranked' : id === 5 ? 'Graveyard' : 'Pending', '2026-11-28T00:00:00.000Z',
      JSON.stringify([{ id: id + 100, stars: 5 }]));
  }
  return db;
}

test('stale refresh batches unique active difficulties and keeps fresh unchanged sets', async t => {
  const db = await fixture(t);
  const now = Date.parse('2026-11-29T00:00:00Z');
  const refreshed = [];
  assert.equal(await refreshStaleBeatmaps(db, {
    now,
    fetchBatch: async ids => {
      assert.deepEqual(ids, [101, 104]);
      return [{ beatmapset: { id: 1, status: 'ranked' }, difficulty_rating: 5.2 }, { beatmapset: { id: 4, status: 'pending' }, difficulty_rating: 5 }];
    },
    refresh: async (_db, setId, _, options) => {
      assert.equal(options.expectedCacheUpdatedAt, '2026-11-28T00:00:00.000Z');
      refreshed.push(setId);
      return { last_updated: options.expectedCacheUpdatedAt };
    },
  }), 1);
  assert.deepEqual(refreshed, [1]);
  assert.ok((await db.get('SELECT metadata_check_after FROM beatmap_cache WHERE beatmapset_id = 4')).metadata_check_after);
});

test('metadata bookmarks return changed request IDs and invalidate after data replacement', async t => {
  const db = await fixture(t);
  resetMetadataChanges();
  const initial = await metadataChangesSince(db, '');
  noteMetadataChange(1);
  noteMetadataChange(1);
  noteMetadataChange(90);
  const updated = await metadataChangesSince(db, initial.cursor);
  assert.deepEqual(updated.ids.sort(), [1, 2]);
  assert.deepEqual((await metadataChangesSince(db, updated.cursor)).ids, []);
  resetMetadataChanges();
  assert.equal((await metadataChangesSince(db, updated.cursor)).reset, true);
});
