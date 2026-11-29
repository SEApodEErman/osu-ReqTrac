import assert from 'node:assert/strict';
import test from 'node:test';
import { api, ApiError, OSU_API_ACTIVITY_EVENT } from '../src/api/client.js';

test('backup downloads return a Blob and HTTP errors remain structured errors', async (t) => {
  const backup = '{"version":"5.0.0"}';
  t.mock.method(globalThis, 'fetch', async () => new Response(backup));
  const blob = await api.get('/api/migration/export', { responseType: 'blob' });
  assert.ok(blob instanceof Blob);
  assert.equal(await blob.text(), backup);

  fetch.mock.mockImplementation(async () => Response.json({ error: 'Backup unavailable' }, { status: 500 }));
  await assert.rejects(api.get('/api/migration/export', { responseType: 'blob' }), error => (
    error instanceof ApiError && error.status === 500 && error.message === 'Backup unavailable'
  ));
});

test('a download timeout also covers the response body', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_path, { signal }) => ({
    ok: true,
    blob: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  }));
  await assert.rejects(api.get('/api/migration/export', { responseType: 'blob', timeoutMs: 10 }), { code: 'TIMEOUT' });
});

test('only opted-in osu! requests signal activity at start and settlement', async (t) => {
  const previousWindow = globalThis.window;
  const eventTarget = new EventTarget();
  globalThis.window = eventTarget;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  let activityCount = 0;
  eventTarget.addEventListener(OSU_API_ACTIVITY_EVENT, () => { activityCount += 1; });
  const response = Promise.withResolvers();
  const fetchStub = t.mock.method(globalThis, 'fetch', async () => response.promise);

  const activity = api.post('/api/beatmaps/sync/retry', undefined, { osuActivity: true });
  assert.equal(activityCount, 1);
  response.resolve(Response.json({ queued: 1 }));
  await activity;
  assert.equal(activityCount, 2);

  fetchStub.mock.mockImplementation(async () => Response.json({ queuedRequests: 1 }));
  await api.get('/api/osu/status');
  assert.equal(activityCount, 2);
});
