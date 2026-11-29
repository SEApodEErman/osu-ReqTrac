const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, realpath, rename, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createProjectFolders } = require('../../electron/projectFolders');

test('project folders open only a verified saved directory and do not follow a reused request ID', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'reqtrac-project-test-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const selected = path.join(workspace, 'sample');
  await mkdir(selected);
  let identity = 'a'.repeat(32);
  const opened = [];
  const folders = createProjectFolders({
    filename: path.join(workspace, 'project-folders.json'),
    getIdentity: async () => identity,
    chooseFolder: async () => selected,
    openPath: async dir => { opened.push(dir); },
  });
  assert.equal(await folders.status(1), false);
  assert.equal(await folders.pick(1), true);
  assert.equal(await folders.status(1), true);
  await folders.open(1);
  assert.deepEqual(opened, [await realpath(selected)]);

  identity = 'b'.repeat(32);
  assert.equal(await folders.status(1), false);
  await assert.rejects(folders.open(1), /Choose a project folder/);
  identity = 'a'.repeat(32);
  await rename(selected, path.join(workspace, 'moved'));
  await assert.rejects(folders.open(1), /folder is unavailable/);
  await folders.clear(1);
  assert.equal(await folders.status(1), false);
  await assert.rejects(folders.open('1'), /Invalid request ID/);
  assert.equal(opened.length, 1);
});
