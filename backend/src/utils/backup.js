const fs = require('fs');
const path = require('path');

const BACKUP_VERSION = '5.0.0';
const LEGACY_BACKUP_VERSIONS = new Set(['1.0.0', '2.0.0', '3.0.0', '4.0.0']);
const DATA_TABLES = [
  'requests',
  'categories',
  'request_categories',
  'request_guest_difficulties',
  'request_checklist_items',
  'beatmap_cache',
  'beatmap_metadata_sync',
  'users_cache',
  'user_username_history',
  'unavailable_osu_users',
  'history',
  'tags',
  'request_tags',
  'settings'
];

const COVER_STRIP_THRESHOLD_BYTES = 50 * 1024 * 1024;

// Credential rows are local trust anchors: osu! OAuth client credentials and
// Google tokens identify this installation to third-party OAuth providers.
// Restoring a backup must never swap them out — a hostile backup carrying the
// attacker's OAuth client ID would otherwise hijack the next "connect
// account" handshake. A backup's values are only adopted when this machine
// has none of its own (fresh-install migration).
const LOCAL_CREDENTIAL_SETTING_KEYS = [
  'osu_client_id',
  'osu_client_secret',
  'google_access_token',
  'google_refresh_token'
];

function* settingsForRestore(backupSettings = [], localCredentialRows = []) {
  const preservedRows = (localCredentialRows || []).filter(row =>
    LOCAL_CREDENTIAL_SETTING_KEYS.includes(row.key) && row.value
  );
  const preservedKeys = new Set(preservedRows.map(row => row.key));
  for (const row of backupSettings || []) {
    if (!preservedKeys.has(row.key)) yield row;
  }
  yield* preservedRows;
}

function mergeSettingsForRestore(backupSettings, localCredentialRows) {
  return [...settingsForRestore(backupSettings, localCredentialRows)];
}

function shouldStripCovers(version, bodyByteLength) {
  return bodyByteLength > COVER_STRIP_THRESHOLD_BYTES && LEGACY_BACKUP_VERSIONS.has(version);
}

function validateBackup(backup) {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    throw new Error('Invalid backup JSON structure.');
  }
  if (backup.version !== BACKUP_VERSION && !LEGACY_BACKUP_VERSIONS.has(backup.version)) {
    throw new Error(`Unsupported backup version. Expected ${BACKUP_VERSION}, 4.0.0, 3.0.0, 2.0.0, or 1.0.0.`);
  }
  for (const table of DATA_TABLES.filter(table => {
    if (['unavailable_osu_users', 'request_checklist_items'].includes(table)) return false;
    if (['categories', 'request_guest_difficulties', 'user_username_history'].includes(table)) return backup.version === BACKUP_VERSION;
    if (table === 'beatmap_metadata_sync') return backup.version !== '1.0.0';
    return true;
  })) {
    if (!Array.isArray(backup[table])) {
      throw new Error(`Backup is incomplete: missing ${table} data.`);
    }
  }
  if (backup.version === '1.0.0' && backup.beatmap_metadata_sync !== undefined && !Array.isArray(backup.beatmap_metadata_sync)) {
    throw new Error('Backup beatmap_metadata_sync must be an array.');
  }
  if (backup.cover_files !== undefined && !Array.isArray(backup.cover_files)) {
    throw new Error('Backup cover_files must be an array.');
  }
  if (backup.sqlite_sequence !== undefined && !Array.isArray(backup.sqlite_sequence)) {
    throw new Error('Backup sqlite_sequence must be an array.');
  }
  return {
    ...backup,
    _hasCoverFiles: Array.isArray(backup.cover_files),
    categories: backup.categories || [],
    request_guest_difficulties: backup.request_guest_difficulties || [],
    beatmap_metadata_sync: backup.beatmap_metadata_sync || [],
    user_username_history: backup.user_username_history || [],
    unavailable_osu_users: backup.unavailable_osu_users || [],
    cover_files: backup.cover_files || [],
    sqlite_sequence: backup.sqlite_sequence || []
  };
}

async function readCoverFiles(coversDir) {
  const coverFiles = [];
  for (const filename of await fs.promises.readdir(coversDir)) {
    if (filename === 'default.jpg' || !/\.jpe?g$/i.test(filename)) continue;
    const filePath = path.join(coversDir, filename);
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) continue;
    coverFiles.push({ filename, data: (await fs.promises.readFile(filePath)).toString('base64') });
  }
  return coverFiles;
}

async function getCoverStorageUsage(coversDir) {
  let bytes = 0;
  let fileCount = 0;

  for (const filename of await fs.promises.readdir(coversDir)) {
    if (filename === 'default.jpg' || !/\.jpe?g$/i.test(filename)) continue;
    const stat = await fs.promises.stat(path.join(coversDir, filename));
    if (!stat.isFile()) continue;
    bytes += stat.size;
    fileCount += 1;
  }

  return { bytes, fileCount };
}

function safeCoverFilename(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName || safeName !== filename || /^default\.jpg$/i.test(safeName) || !/^[A-Za-z0-9_.-]+\.jpe?g$/i.test(safeName)) {
    throw new Error(`Invalid cover filename in backup: ${filename}`);
  }
  return safeName;
}

async function snapshotCoverFiles(coversDir, workspace) {
  const copyDir = path.join(workspace, 'covers');
  const coverNames = async dir => (await fs.promises.readdir(dir, { withFileTypes: true }))
    .filter(entry => (entry.isFile() || entry.isSymbolicLink()) && entry.name !== 'default.jpg' && /\.jpe?g$/i.test(entry.name))
    .map(entry => entry.name);
  await fs.promises.mkdir(copyDir);
  const originals = new Set(await coverNames(coversDir));
  for (const filename of originals) {
    await fs.promises.copyFile(path.join(coversDir, filename), path.join(copyDir, filename));
  }
  return async () => {
    for (const filename of await coverNames(coversDir)) {
      if (!originals.has(filename)) await fs.promises.unlink(path.join(coversDir, filename));
    }
    for (const filename of originals) {
      await fs.promises.copyFile(path.join(copyDir, filename), path.join(coversDir, filename));
    }
  };
}

async function writeCoverFiles(coversDir, coverFiles = []) {
  const allowed = new Set();
  for (const cover of coverFiles) {
    const filename = safeCoverFilename(cover.filename);
    const data = Buffer.from(String(cover.data || ''), 'base64');
    await fs.promises.writeFile(path.join(coversDir, filename), data);
    allowed.add(filename);
  }

  for (const filename of await fs.promises.readdir(coversDir)) {
    if (filename !== 'default.jpg' && /\.jpe?g$/i.test(filename) && !allowed.has(filename)) {
      await fs.promises.unlink(path.join(coversDir, filename));
    }
  }
}

module.exports = {
  BACKUP_VERSION,
  COVER_STRIP_THRESHOLD_BYTES,
  DATA_TABLES,
  LOCAL_CREDENTIAL_SETTING_KEYS,
  getCoverStorageUsage,
  mergeSettingsForRestore,
  readCoverFiles,
  safeCoverFilename,
  settingsForRestore,
  snapshotCoverFiles,
  shouldStripCovers,
  validateBackup,
  writeCoverFiles
};
