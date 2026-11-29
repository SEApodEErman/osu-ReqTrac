import React, { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { api } from '../api/client';

export default function PublicQueueSettings({ onNotify }) {
  const [intake, setIntake] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api.get('/api/google/intake', { signal: controller.signal }).then(setIntake).catch(error => {
      if (!controller.signal.aborted) onNotify(error.message, 'error');
    });
    return () => controller.abort();
  }, [onNotify]);

  const save = async event => {
    event.preventDefault();
    setBusy(true);
    try {
      setIntake(await api.patch('/api/google/intake', intake));
      onNotify('Queue status saved. Sync the sheet to publish it.', 'success');
    } catch (error) {
      onNotify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const copySummary = async () => {
    try {
      const { status, active, completed, dueSoon, sheetUrl } = await api.get('/api/google/summary');
      const lines = [status ? `**Request queue · ${status}**` : '**Request queue**',
        `${active} active · ${dueSoon} due this week · ${completed} completed`];
      if (sheetUrl) lines.push(`<${sheetUrl}>`);
      await navigator.clipboard.writeText(lines.join('\n'));
      onNotify('Discord summary copied.', 'success');
    } catch (error) {
      onNotify(`Couldn’t copy the summary. ${error.message}`, 'error');
    }
  };

  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">Public queue status</div>
        <div className="settings-row-description">The published sheet stays readable to anyone with the link. Your status tells them whether you’re taking requests.</div>
        {intake && <form className="field" onSubmit={save} style={{ marginTop: 8 }}>
          <select className="input" aria-label="Public queue status" value={intake.status} onChange={event => setIntake(current => ({ ...current, status: event.target.value }))} disabled={busy}>
            <option value="">No queue status</option>
            {['Open', 'Friends only', 'Closed'].map(status => <option key={status}>{status}</option>)}
          </select>
          {intake.status && <input type="text" className="input" aria-label="Public slot note" placeholder="Public slot note (optional)" maxLength={240} value={intake.note} onChange={event => setIntake(current => ({ ...current, note: event.target.value }))} disabled={busy} />}
          <button type="submit" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={busy}>Save queue status</button>
        </form>}
      </div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copySummary()}><Copy size={14} />Copy Discord summary</button>
    </div>
  );
}
