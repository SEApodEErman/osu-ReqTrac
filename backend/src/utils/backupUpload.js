const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGunzip, createInflate, createBrotliDecompress } = require('node:zlib');
const { parser } = require('stream-json');
const Assembler = require('stream-json/assembler.js').default;
const { open } = require('./sqliteAdapter');
const { DATA_TABLES, COVER_STRIP_THRESHOLD_BYTES, shouldStripCovers, validateBackup, safeCoverFilename } = require('./backup');

const UPLOAD_LIMIT = 1024 ** 3;
const BACKUP_ARRAYS = new Set([...DATA_TABLES, 'cover_files', 'sqlite_sequence']);
const SCALARS = {
  startKey: ['endKey', 'keyValue'],
  startString: ['endString', 'stringValue'],
  startNumber: ['endNumber', 'numberValue'],
};

function uploadError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

async function spoolUpload(input, filename, encoding) {
  const decompressors = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress };
  const decompress = Object.hasOwn(decompressors, encoding) && decompressors[encoding];
  if (encoding !== 'identity' && !decompress) throw uploadError('Unsupported backup content encoding.', 415);
  let bytes = 0;
  const counter = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > UPLOAD_LIMIT) return done(uploadError('The backup exceeds the 1 GiB upload limit.', 413));
      done(null, chunk);
    },
  });
  // Keep the request socket available for the error response when the limit is reached.
  const source = Readable.from(input.iterator({ destroyOnReturn: false }));
  try {
    await pipeline(source, ...(decompress ? [decompress()] : []), counter, fs.createWriteStream(filename, { mode: 0o600 }));
  } catch (error) {
    if (decompress && error.code?.startsWith('Z_')) throw uploadError('Invalid compressed backup.');
    throw error;
  }
  return bytes;
}

async function readScalar(first, next, charge) {
  const [end] = SCALARS[first.name];
  let value = '';
  for (let token = await next(); token.name !== end; token = await next()) {
    if (charge) {
      charge(token.value.length);
      value += token.value;
    }
  }
  return value;
}

async function readValue(first, next, keep, limit = COVER_STRIP_THRESHOLD_BYTES) {
  const assembler = keep ? new Assembler() : null;
  let remaining = limit;
  const charge = keep ? size => {
    remaining -= size;
    if (remaining < 0) throw uploadError('An individual backup record is too large.', 413);
  } : null;
  let depth = 0;
  let token = first;
  do {
    if (token.name === 'startObject' || token.name === 'startArray') depth += 1;
    if (token.name === 'endObject' || token.name === 'endArray') depth -= 1;
    if (depth > 64) throw uploadError('Backup JSON is nested too deeply.');
    charge?.(1);
    if (Object.hasOwn(SCALARS, token.name)) {
      const value = await readScalar(token, next, charge);
      assembler?.consume({ name: SCALARS[token.name][1], value });
    } else {
      assembler?.consume(token);
    }
    if (depth === 0) break;
    token = await next();
  } while (true);
  return assembler?.current;
}

async function visitBackup(filename, visit) {
  const stream = fs.createReadStream(filename).compose(parser.asStream({ packValues: false, streamValues: true }));
  const iterator = stream[Symbol.asyncIterator]();
  const next = async () => {
    const { value, done } = await iterator.next();
    if (done) throw uploadError('Incomplete backup JSON.');
    return value;
  };
  try {
    if ((await next()).name !== 'startObject') throw uploadError('Invalid backup JSON structure.');
    for (let token = await next(); token.name !== 'endObject'; token = await next()) {
      if (token.name !== 'startKey') throw uploadError('Invalid backup JSON field.');
      let length = 0;
      const key = await readScalar(token, next, size => {
        length += size;
        if (length > 1024) throw uploadError('Backup JSON field name is too long.');
      });
      if (await visit(key, await next(), next)) return;
    }
    if (!(await iterator.next()).done) throw uploadError('Extra data after backup JSON.');
  } catch (error) {
    if (error.code || error.status) throw error;
    throw uploadError(`Invalid backup JSON. ${error.message}`);
  } finally {
    await iterator.return();
  }
}

async function stageBackup(input, { encoding = 'identity' } = {}) {
  const workspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'reqtrac-restore-'));
  const filename = path.join(workspace, 'upload.json');
  let db;
  const cleanup = async () => {
    try { await db?.close(); } finally { await fs.promises.rm(workspace, { recursive: true, force: true }); }
  };
  try {
    const bytes = await spoolUpload(input, filename, encoding);
    let version;
    // Only large uploads need to know the version before decoding cover rows.
    // Stop as soon as it is found, even if it follows the cover array.
    if (bytes > COVER_STRIP_THRESHOLD_BYTES) {
      await visitBackup(filename, async (key, token, next) => {
        if (key === 'version') {
          version = await readValue(token, next, true, 1024);
          return true;
        }
        await readValue(token, next, false);
        return false;
      });
    }

    db = await open({ filename: path.join(workspace, 'rows.sqlite') });
    await db.exec('CREATE TABLE staged (name TEXT NOT NULL, payload TEXT NOT NULL); CREATE INDEX staged_name ON staged(name); BEGIN');
    const shape = Object.create(null);
    await visitBackup(filename, async (key, token, next) => {
      if (key !== 'version' && !BACKUP_ARRAYS.has(key)) {
        await readValue(token, next, false);
        return;
      }
      if (Object.hasOwn(shape, key)) throw uploadError(`Duplicate backup field: ${key}.`);
      if (key === 'version') {
        shape.version = await readValue(token, next, true, 1024);
        return;
      }
      if (token.name !== 'startArray') throw uploadError(`Backup ${key} must be an array.`);
      shape[key] = [];
      let rowToken = await next();
      const strip = key === 'cover_files' && rowToken.name !== 'endArray' && shouldStripCovers(version, bytes);
      for (; rowToken.name !== 'endArray'; rowToken = await next()) {
        const row = await readValue(rowToken, next, !strip);
        if (strip) continue;
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw uploadError(`Invalid row in backup ${key}.`);
        if (key === 'cover_files') safeCoverFilename(row.filename);
        await db.run('INSERT INTO staged (name, payload) VALUES (?, ?)', key, JSON.stringify(row));
      }
      if (strip) shape[key] = undefined;
    });
    let validated;
    try {
      validated = validateBackup(shape);
    } catch (error) {
      throw uploadError(error.message);
    }
    await db.exec('COMMIT');
    await fs.promises.unlink(filename);
    return {
      version: validated.version,
      hasCoverFiles: validated._hasCoverFiles,
      workspace,
      *rows(table) {
        for (const row of db.iterate('SELECT payload FROM staged WHERE name = ? ORDER BY rowid', table)) {
          yield JSON.parse(row.payload);
        }
      },
      cleanup,
    };
  } catch (error) {
    await cleanup().catch(cleanupError => console.error('[migration] Failed to clean up backup staging:', cleanupError.message));
    throw error;
  }
}

module.exports = { stageBackup };
