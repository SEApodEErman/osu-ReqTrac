const { localDateString } = require('../backend/src/utils/requestHold');

function createDeadlineDigest({ now = () => new Date(), enabled, lastShown, getSummary, notify, recordShown }) {
  let inFlight;
  let shownDay;
  return function check() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const day = localDateString(now());
      if (!enabled() || day === shownDay || day === lastShown()) return false;
      const summary = await getSummary();
      if (!enabled() || summary.day !== day || localDateString(now()) !== day || !(summary.overdue + summary.dueSoon)) return false;
      notify(summary);
      shownDay = day;
      recordShown(day);
      return true;
    })().finally(() => { inFlight = null; });
    return inFlight;
  };
}

module.exports = { createDeadlineDigest };
