const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { gzipSync } = require('node:zlib');
const { mkdtemp, mkdir, writeFile, readFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { stageBackup } = require('../src/utils/backupUpload');
const { DATA_TABLES, COVER_STRIP_THRESHOLD_BYTES, snapshotCoverFiles, writeCoverFiles } = require('../src/utils/backup');

const tables = Object.fromEntries(DATA_TABLES.map(table => [table, []]));
const cover = { filename: '1.jpg', data: 'YQ==' };
const openBackup = (body, options) => stageBackup(Readable.from(body), options);

test('backup streams preserve supported v1 through v5 table layouts', async () => {
  for (let version = 1; version <= 5; version += 1) {
    const backup = { ...tables, version: `${version}.0.0`, requests: [{ id: 9, notes: '雨 🎵' }] };
    if (version === 1) delete backup.beatmap_metadata_sync;
    if (version < 5) {
      delete backup.categories;
      delete backup.request_guest_difficulties;
      delete backup.user_username_history;
      backup.cover_files = [cover];
    }
    const staged = await openBackup([gzipSync(JSON.stringify(backup))], { encoding: 'gzip' });
    try {
      assert.equal(staged.version, backup.version);
      assert.deepEqual([...staged.rows('requests')], backup.requests);
      assert.equal(staged.hasCoverFiles, version < 5);
      assert.deepEqual([...staged.rows('cover_files')], backup.cover_files || []);
    } finally {
      await staged.cleanup();
    }
  }
});

test('exactly 50 MiB keeps legacy covers and larger input skips cover strings with a late version', async () => {
  const backup = JSON.stringify({ ...tables, version: '4.0.0' });
  const chunk = Buffer.alloc(1024 * 1024, 65);
  const small = JSON.stringify({ ...tables, version: '4.0.0', cover_files: [cover] });
  function* padWith(chunk, size) {
    for (let left = size; left > 0; left -= chunk.length) yield chunk.subarray(0, Math.min(left, chunk.length));
  }
  const boundary = await openBackup([Buffer.from(small), ...padWith(Buffer.alloc(chunk.length, 32), COVER_STRIP_THRESHOLD_BYTES - Buffer.byteLength(small))]);
  try {
    assert.equal(boundary.hasCoverFiles, true);
    assert.deepEqual([...boundary.rows('cover_files')], [cover]);
  } finally {
    await boundary.cleanup();
  }

  function* large(tail) {
    yield Buffer.from('{"cover_files":[{"filename":"1.jpg","data":"');
    yield* padWith(chunk, COVER_STRIP_THRESHOLD_BYTES + 1);
    yield Buffer.from('"}],' + backup.slice(1) + tail);
  }
  const staged = await openBackup(large(''));
  try {
    assert.equal(staged.hasCoverFiles, false);
    assert.deepEqual([...staged.rows('cover_files')], []);
  } finally {
    await staged.cleanup();
  }
  await assert.rejects(openBackup(large('!')), { status: 400 });
});

test('an interrupted input or invalid JSON never yields a restore stage', async () => {
  async function* interrupted() {
    yield Buffer.from('{"version":"5.0.0"');
    throw Error('client disconnected');
  }
  await assert.rejects(openBackup(interrupted()), /client disconnected/);
  await assert.rejects(openBackup([Buffer.from('{"version":')]), { status: 400 });
  await assert.rejects(openBackup([Buffer.from(JSON.stringify({ ...tables, version: '5.0.0', cover_files: [{ filename: '../hello.jpg' }] }))]), { status: 400 });
});

test('disk snapshot rolls back an interrupted cover replacement', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reqtrac-cover-test-'));
  const covers = path.join(dir, 'live');
  try {
    await mkdir(covers);
    await writeFile(path.join(covers, '1.jpg'), 'previous cover');
    await writeFile(path.join(covers, 'default.jpg'), 'placeholder');
    const undo = await snapshotCoverFiles(covers, dir);
    function* interrupted() {
      yield cover;
      yield { filename: '2.jpg', data: cover.data };
      throw Error('write interrupted');
    }
    await assert.rejects(writeCoverFiles(covers, interrupted()), /write interrupted/);
    await undo();
    assert.deepEqual((await readdir(covers)).sort(), ['1.jpg', 'default.jpg']);
    assert.equal(await readFile(path.join(covers, '1.jpg'), 'utf8'), 'previous cover');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
