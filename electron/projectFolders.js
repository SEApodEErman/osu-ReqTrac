const fs = require('node:fs/promises');
const { readLocalSettings, writeLocalSettings } = require('./localSettings');

function createProjectFolders({ filename, getIdentity, chooseFolder, openPath }) {
  async function identityFor(id) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid request ID.');
    const identity = await getIdentity(id);
    if (typeof identity !== 'string' || !/^[a-f\d]{32}$/i.test(identity)) throw new Error('Request identity is unavailable.');
    return identity;
  }

  async function directoryPath(folder) {
    try {
      const realPath = await fs.realpath(folder);
      if ((await fs.stat(realPath)).isDirectory()) return realPath;
    } catch {
      // The folder can move or go offline after it is selected.
    }
    throw new Error('Project folder is unavailable. Choose it again.');
  }

  return {
    async status(id) {
      const identity = await identityFor(id);
      return readLocalSettings(filename)[id]?.identity === identity;
    },
    async pick(id) {
      const identity = await identityFor(id);
      const selected = await chooseFolder();
      if (!selected) return false;
      const folder = await directoryPath(selected);
      if (await identityFor(id) !== identity) throw new Error('The request changed while choosing its folder.');
      const saved = readLocalSettings(filename);
      saved[id] = { identity, folder };
      writeLocalSettings(filename, saved);
      return true;
    },
    async clear(id) {
      const identity = await identityFor(id);
      const saved = readLocalSettings(filename);
      if (saved[id]?.identity === identity) {
        delete saved[id];
        writeLocalSettings(filename, saved);
      }
    },
    async open(id) {
      const identity = await identityFor(id);
      const saved = readLocalSettings(filename)[id];
      if (saved?.identity !== identity) throw new Error('Choose a project folder first.');
      const folder = await directoryPath(saved.folder);
      if (await identityFor(id) !== identity) throw new Error('The request changed while opening its folder.');
      const message = await openPath(folder);
      if (message) throw new Error(message);
    },
  };
}

module.exports = { createProjectFolders };
