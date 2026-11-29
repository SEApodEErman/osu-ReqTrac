const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/utils/sqliteAdapter');
const { getDashboardStats, getDeadlineDigest, resolveStatsCategoryId } = require('../src/routes/stats');

async function createStatsDatabase() {
  const db = await open({ filename: ':memory:' });
  await db.exec(`
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE requests (
      id INTEGER PRIMARY KEY,
      beatmapset_id INTEGER,
      requester_id INTEGER,
      requester_username TEXT,
      request_status TEXT NOT NULL,
      deadline TEXT,
      on_hold INTEGER NOT NULL DEFAULT 0,
      hold_until TEXT,
      completed_date TEXT,
      added_date TEXT
    );
    CREATE TABLE request_categories (
      request_id INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      UNIQUE(request_id, category_id)
    );
    CREATE TABLE beatmap_cache (
      beatmapset_id INTEGER PRIMARY KEY,
      ranked_status TEXT,
      difficulties_json TEXT,
      creator TEXT,
      creator_id INTEGER,
      ranked_date TEXT,
      osu_last_updated TEXT
    );
    CREATE TABLE users_cache (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL,
      avatar_url TEXT,
      country_code TEXT
    );

    INSERT INTO categories VALUES
      (1, 'Hitsounds', 1),
      (2, 'Storyboards', 1),
      (3, 'Archived', 0),
      (4, 'Empty', 1);
    INSERT INTO users_cache VALUES
      (10, 'Alice', 'alice.png', 'MY'),
      (20, 'Bob', 'bob.png', 'US');
    INSERT INTO requests (id, beatmapset_id, requester_id, requester_username, request_status, deadline, completed_date, added_date) VALUES
      (1, 101, 10, 'OldAlice', 'Completed', NULL, '2025-04-01', '2025-03-10T00:00:00Z'),
      (2, 102, 20, 'Bob', 'Working', '2026-07-25', NULL, '2026-07-02'),
      (3, 103, 10, 'Alice', 'Completed', NULL, '2026-02-01', '2026-01-20T12:00:00Z');
    INSERT INTO request_categories VALUES
      (1, 1), (1, 2),
      (2, 1),
      (3, 2);
    INSERT INTO beatmap_cache VALUES
      (101, 'Ranked', '[{"drain":600},{"drain":540}]', 'MapperA', 100, '2025-03-01', '2025-03-01'),
      (102, 'Pending', '[{"drain":900}]', 'MapperB', 200, NULL, '2026-07-01'),
      (103, 'Loved', '[{"drain":3600}]', 'MapperC', 300, '2026-01-15', '2026-01-15');
  `);
  return db;
}

test('dashboard statistics scope every panel by category without duplicating multi-category requests', async () => {
  const db = await createStatsDatabase();
  const now = new Date('2026-07-21T00:00:00.000Z');

  const all = await getDashboardStats(db, { now });
  assert.deepEqual(all.overview, { total: 3, active: 1, completed: 2, dueSoon: 1, overdue: 0 });
  assert.equal(all.stats.totalDrainTime, '1.2 hours');
  assert.equal(all.requesterBreakdown.find(row => row.username === 'Alice').count, 2);

  const hitsounds = await getDashboardStats(db, { categoryId: 1, now });
  assert.deepEqual(hitsounds.overview, { total: 2, active: 1, completed: 1, dueSoon: 1, overdue: 0 });
  assert.deepEqual(hitsounds.stats, {
    completedCount: 1,
    totalDrainTime: '10 minutes',
    rankedCompletedCount: 1,
    mostFrequentRequester: 'Alice',
  });
  assert.deepEqual(hitsounds.yearSummary, [{
    year: 2025,
    completedCount: 1,
    totalDrainTime: '10 minutes',
    mostRequestedUser: 'Alice',
  }]);
  assert.deepEqual(hitsounds.requesterBreakdown.map(row => [row.username, row.count]), [
    ['Alice', 1],
    ['Bob', 1],
  ]);

  const storyboards = await getDashboardStats(db, { categoryId: 2, now });
  assert.deepEqual(storyboards.overview, { total: 2, active: 0, completed: 2, dueSoon: 0, overdue: 0 });
  assert.equal(storyboards.stats.totalDrainTime, '1.2 hours');
  assert.equal(storyboards.stats.rankedCompletedCount, 1);
  assert.deepEqual(storyboards.yearSummary.map(row => row.year), [2026, 2025]);

  const empty = await getDashboardStats(db, { categoryId: 4, now });
  assert.deepEqual(empty.overview, { total: 0, active: 0, completed: 0, dueSoon: 0, overdue: 0 });
  assert.equal(empty.stats.totalDrainTime, '0 hours');
  assert.deepEqual(empty.yearSummary, []);
  assert.deepEqual(empty.requesterBreakdown, []);

  await db.close();
});

test('held requests count as active and return to deadline counts on the follow-up day', async t => {
  const db = await createStatsDatabase();
  t.after(() => db.close());
  await db.run("UPDATE requests SET on_hold = 1, hold_until = '2026-07-27' WHERE id = 2");
  const before = await getDashboardStats(db, { categoryId: 1, now: new Date(2026, 6, 26) });
  const followUp = await getDashboardStats(db, { categoryId: 1, now: new Date(2026, 6, 27) });
  assert.equal(before.overview.active, 1);
  assert.equal(before.overview.overdue, 0);
  assert.equal(followUp.overview.overdue, 1);
});

test('deadline digest includes overdue and the next 48 hours, with the same hold rule', async t => {
  const db = await createStatsDatabase();
  t.after(() => db.close());
  assert.deepEqual(await getDeadlineDigest(db, new Date(2026, 6, 22, 9)), { day: '2026-07-22', overdue: 0, dueSoon: 0 });
  assert.deepEqual(await getDeadlineDigest(db, new Date(2026, 6, 23, 9)), { day: '2026-07-23', overdue: 0, dueSoon: 1 });
  await db.run("UPDATE requests SET on_hold = 1, hold_until = '2026-07-27' WHERE id = 2");
  assert.deepEqual(await getDeadlineDigest(db, new Date(2026, 6, 26, 9)), { day: '2026-07-26', overdue: 0, dueSoon: 0 });
  assert.deepEqual(await getDeadlineDigest(db, new Date(2026, 6, 27, 9)), { day: '2026-07-27', overdue: 1, dueSoon: 0 });
});

test('dashboard statistics exclude the connected mapper from requester rankings', async () => {
  const db = await createStatsDatabase();
  const now = new Date(2026, 6, 21);
  const stats = await getDashboardStats(db, { now, excludeUserId: '10', excludeUsername: 'Alice' });
  assert.deepEqual(stats.requesterBreakdown.map(row => row.username), ['Bob']);
  assert.equal(stats.stats.mostFrequentRequester, 'None');
  assert.ok(stats.yearSummary.every(row => row.mostRequestedUser === 'None'));
  await db.close();
});

test('dashboard statistics report overdue work and a 12-month activity trend', async () => {
  const db = await createStatsDatabase();
  const now = new Date(2026, 6, 30);
  const stats = await getDashboardStats(db, { now });
  assert.equal(stats.overview.overdue, 1);
  assert.equal(stats.overview.dueSoon, 0);
  assert.equal(stats.monthlyActivity.length, 12);
  assert.equal(stats.monthlyActivity.at(-1).month, '2026-07');
  assert.deepEqual(stats.monthlyActivity.find(row => row.month === '2026-07'), { month: '2026-07', added: 1, completed: 0 });
  assert.deepEqual(stats.monthlyActivity.find(row => row.month === '2026-01'), { month: '2026-01', added: 1, completed: 0 });
  assert.deepEqual(stats.monthlyActivity.find(row => row.month === '2026-02'), { month: '2026-02', added: 0, completed: 1 });

  // A request due today counts as overdue, not due this week, matching the
  // Overview's drill-through filters.
  const dueToday = await getDashboardStats(db, { now: new Date(2026, 6, 25, 15) });
  assert.equal(dueToday.overview.overdue, 1);
  assert.equal(dueToday.overview.dueSoon, 0);
  await db.close();
});

test('dashboard category validation accepts All and rejects invalid or inactive categories', async () => {
  const db = await createStatsDatabase();
  assert.equal(await resolveStatsCategoryId(db, undefined), null);
  assert.equal(await resolveStatsCategoryId(db, 'all'), null);
  assert.equal(await resolveStatsCategoryId(db, '1'), 1);
  await assert.rejects(() => resolveStatsCategoryId(db, 'nope'), { status: 400 });
  await assert.rejects(() => resolveStatsCategoryId(db, '3'), { status: 400 });
  await assert.rejects(() => resolveStatsCategoryId(db, '999'), { status: 400 });
  await db.close();
});
