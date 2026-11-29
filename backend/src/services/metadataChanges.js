const { randomUUID } = require('node:crypto');

const MAX_CHANGES = 1000;
let epoch = randomUUID();
let sequence = 0;
const events = new Map();

function noteMetadataChange(beatmapsetId) {
  events.set(++sequence, beatmapsetId);
  if (events.size > MAX_CHANGES) events.delete(events.keys().next().value);
}

function resetMetadataChanges() {
  epoch = randomUUID();
  sequence = 0;
  events.clear();
}

async function metadataChangesSince(db, bookmark) {
  const cursor = `${epoch}:${sequence}`;
  const [expectedEpoch, offset] = bookmark ? bookmark.split(':') : [epoch, '0'];
  const previous = Number(offset);
  if (expectedEpoch !== epoch || !Number.isSafeInteger(previous) || previous < sequence - events.size || previous > sequence) {
    return { cursor, reset: true, ids: [] };
  }
  const sets = [...new Set([...events].filter(([seq]) => seq > previous).map(([, id]) => id))];
  if (!sets.length) return { cursor, ids: [] };
  const rows = await db.all(`SELECT id FROM requests WHERE beatmapset_id IN (${sets.map(() => '?').join(', ')})`, sets);
  return { cursor, ids: rows.map(row => row.id) };
}

module.exports = { metadataChangesSince, noteMetadataChange, resetMetadataChanges };
