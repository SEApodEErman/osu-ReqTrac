import React, { useEffect, useState } from 'react';

export default function DesktopOptions({ desktop, onNotify }) {
  const [options, setOptions] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    desktop.get().then(value => {
      if (active) setOptions(value);
    }).catch(error => {
      if (active) onNotify(error.message, 'error');
    });
    return () => { active = false; };
  }, [desktop, onNotify]);

  const toggle = async (key, value) => {
    setSaving(true);
    try {
      setOptions(await desktop.set(key, value));
    } catch (error) {
      onNotify(error.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!options) return null;
  return (
    <>
      <label className="settings-row">
        <span className="settings-row-text">
          <span className="settings-row-title">Close to tray</span>
          <span className="settings-row-description">Keep ReqTrac running when you close the window. Use Quit in the tray menu to exit.</span>
        </span>
        <span className="switch"><input type="checkbox" checked={options.closeToTray} disabled={saving} onChange={event => void toggle('closeToTray', event.target.checked)} /></span>
      </label>
      <label className="settings-row">
        <span className="settings-row-text">
          <span className="settings-row-title">Desktop deadline reminders</span>
          <span className="settings-row-description">{options.notificationsSupported
            ? 'Get one reminder per day while ReqTrac is running if requests are overdue or due within 48 hours.'
            : 'This desktop session does not support system notifications.'}</span>
        </span>
        <span className="switch"><input type="checkbox" checked={options.deadlineReminders} disabled={saving || !options.notificationsSupported} onChange={event => void toggle('deadlineReminders', event.target.checked)} /></span>
      </label>
    </>
  );
}
