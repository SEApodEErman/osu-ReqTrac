const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeadlineDigest } = require('../../electron/deadlineDigest');
const { localDateString } = require('../src/utils/requestHold');

test('reminders opt in, coalesce startup and wake, and deduplicate across restarts', async () => {
  let enabled = false;
  let today = new Date(2026, 10, 29, 23, 30);
  let lastShown;
  let calls = 0;
  const notifications = [];
  const options = {
    now: () => today,
    enabled: () => enabled,
    lastShown: () => lastShown,
    getSummary: async () => { calls += 1; return { day: localDateString(today), overdue: 1, dueSoon: 2 }; },
    notify: summary => notifications.push(summary),
    recordShown: day => { lastShown = day; },
  };
  const check = createDeadlineDigest(options);
  assert.equal(await check(), false);
  assert.equal(calls, 0);
  enabled = true;
  await Promise.all([check(), check(), check()]);
  assert.equal(notifications.length, 1);
  assert.equal(calls, 1);
  assert.equal(await createDeadlineDigest(options)(), false);
  today = new Date(2026, 10, 30, 0, 5);
  assert.equal(await check(), true);
  assert.equal(notifications.length, 2);
});
