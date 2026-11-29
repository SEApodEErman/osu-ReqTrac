const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureRequestHoldRules } = require('../src/db');
const { open } = require('../src/utils/sqliteAdapter');

test('completed and cancelled requests lose old holds on startup, update, and restore', async t => {
  const db = await open({ filename: ':memory:' });
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE requests (
      id INTEGER PRIMARY KEY, request_status TEXT, deadline TEXT, on_hold INTEGER, hold_until TEXT
    );
    INSERT INTO requests VALUES
      (1, 'Completed', '2026-11-28', 1, '2026-12-01'),
      (2, 'Working', '2026-11-28', 1, '2026-12-01'),
      (3, 'Accepted', '2026-11-28', 1, NULL);
  `);
  await ensureRequestHoldRules(db);
  await ensureRequestHoldRules(db);
  await db.run("UPDATE requests SET request_status = 'Considering' WHERE id = 2");
  assert.equal((await db.get('SELECT on_hold FROM requests WHERE id = 2')).on_hold, 1);
  await db.run("UPDATE requests SET request_status = 'Cancelled' WHERE id IN (2, 3)");
  await db.run("INSERT INTO requests VALUES (4, 'Completed', '2026-11-28', 1, '2026-12-01')");
  await db.run("UPDATE requests SET request_status = 'Working'");
  const rows = await db.all('SELECT on_hold, hold_until, deadline FROM requests ORDER BY id');
  assert.equal(rows.length, 4);
  for (const row of rows) assert.deepEqual(row, { on_hold: 0, hold_until: null, deadline: '2026-11-28' });
});
