const fs = require('node:fs');

function readLocalSettings(filename) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Could not read local settings:', error.message);
    return {};
  }
}

function writeLocalSettings(filename, values) {
  const temp = `${filename}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(values), { mode: 0o600 });
    fs.renameSync(temp, filename);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

module.exports = { readLocalSettings, writeLocalSettings };
