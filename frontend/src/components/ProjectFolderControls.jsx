import React, { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';

export default function ProjectFolderControls({ requestId, folder, onNotify }) {
  const [linked, setLinked] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    folder.status(requestId).then(value => {
      if (active) setLinked(value);
    }).catch(error => {
      if (active) onNotify(error.message, 'error');
    });
    return () => { active = false; };
  }, [folder, requestId, onNotify]);

  const run = async operation => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      onNotify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <span className="field-label">Project folder</span>
      <div className="view-actions">
        {linked && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => folder.open(requestId))}><FolderOpen size={14} />Open folder</button>}
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(async () => {
          if (await folder.pick(requestId)) setLinked(true);
        })}>{linked ? 'Change folder…' : 'Choose folder…'}</button>
        {linked && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(async () => {
          await folder.clear(requestId);
          setLinked(false);
        })}>Remove link</button>}
      </div>
    </div>
  );
}
