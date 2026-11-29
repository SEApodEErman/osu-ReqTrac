const { ACTIONABLE_REQUEST_SQL, localDateString } = require('./requestHold');

const INTAKE_KEY = 'public_queue_intake';
const INTAKE_STATUSES = new Set(['', 'Open', 'Friends only', 'Closed']);

function normalizeIntake(value) {
  const status = value?.status;
  const note = value?.note ?? '';
  if (!INTAKE_STATUSES.has(status) || typeof note !== 'string' || note.length > 240) {
    throw Object.assign(new Error('Choose a queue status and keep the public slot note within 240 characters.'), { status: 400 });
  }
  return { status, note: status ? note.trim() : '' };
}

async function readPublicIntake(db) {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', INTAKE_KEY);
  try {
    return normalizeIntake(JSON.parse(row?.value || '{}'));
  } catch {
    return { status: '', note: '' };
  }
}

async function savePublicIntake(db, value) {
  const intake = normalizeIntake(value);
  await db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', INTAKE_KEY, JSON.stringify(intake));
  return intake;
}

async function getPublicQueueSummary(db, now = new Date()) {
  const today = localDateString(now);
  const end = new Date(now);
  end.setDate(end.getDate() + 7);
  const counts = await db.get(`
    SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE r.request_status IN ('Accepted', 'Considering', 'Working')) AS active,
      COUNT(*) FILTER (WHERE r.request_status = 'Completed') AS completed,
      COUNT(*) FILTER (WHERE ${ACTIONABLE_REQUEST_SQL} AND r.deadline > ? AND r.deadline <= ?) AS dueSoon
    FROM requests r WHERE r.is_osu_link = 1 AND r.beatmapset_id IS NOT NULL
  `, today, today, localDateString(end));
  const sheet = await db.get(`
    SELECT value FROM settings WHERE key = 'google_sheet_url'
      AND EXISTS (SELECT 1 FROM settings WHERE key = 'google_refresh_token' AND value != '')
  `);
  const validSheet = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]+\/edit(?:\?usp=sharing)?$/;
  const { status } = await readPublicIntake(db);
  return { ...counts, status, sheetUrl: validSheet.test(sheet?.value || '') ? sheet.value : null };
}

module.exports = { getPublicQueueSummary, readPublicIntake, savePublicIntake };
