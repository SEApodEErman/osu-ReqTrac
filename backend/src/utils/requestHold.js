function localDateString(date) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const ACTIVE_REQUEST_STATUSES = ['Accepted', 'Considering', 'Working'];
const isActiveRequestStatus = status => ACTIVE_REQUEST_STATUSES.includes(status);

// The follow-up day is the first day back in the action queue.
const ACTIONABLE_REQUEST_SQL = `r.request_status IN (${ACTIVE_REQUEST_STATUSES.map(status => `'${status}'`).join(', ')})
  AND (r.on_hold = 0 OR (r.hold_until IS NOT NULL AND r.hold_until <= ?))`;

function normalizeRequestHold(onHold, until) {
  if (![true, false, 1, 0].includes(onHold)) {
    throw Object.assign(new Error('Waiting on Requester must be on or off.'), { status: 400 });
  }
  if (!onHold || until == null || until === '') return { on_hold: Number(onHold), hold_until: null };
  const match = typeof until === 'string' && until.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
    if (localDateString(date) === until) return { on_hold: 1, hold_until: until };
  }
  throw Object.assign(new Error('Follow-up date must be a real calendar date in YYYY-MM-DD format.'), { status: 400 });
}

module.exports = { ACTIONABLE_REQUEST_SQL, isActiveRequestStatus, localDateString, normalizeRequestHold };
