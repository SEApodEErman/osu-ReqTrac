import React from 'react';
import { Plus, X } from 'lucide-react';
import { GAMEMODES } from '../utils/requestConstants';
import { createManualGuestDifficulty, isUploadedGuestDifficulty } from '../utils/guestDifficulties';

export default function ManualGuestDifficultyEditor({ rows, onChange, addLabel }) {
  const manualRows = rows.map((row, index) => ({ row, index })).filter(({ row }) => !isUploadedGuestDifficulty(row));
  const updateRow = (index, patch) => onChange(current => current.map((row, rowIndex) => (
    rowIndex === index ? { ...row, ...patch } : row
  )));

  return (
    <>
      {manualRows.map(({ row, index }) => (
        <div key={index} className="guest-diff-row">
          <select className="input input-sm" value={row.gamemode || 'osu'} onChange={event => updateRow(index, { gamemode: event.target.value })} aria-label="Game mode">
            {GAMEMODES.map(mode => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
          </select>
          <input className="input input-sm" placeholder="Difficulty name" value={row.difficulty_name || ''} onChange={event => updateRow(index, { difficulty_name: event.target.value })} />
          <input className="input input-sm" type="number" min="0" step="0.01" placeholder="Target ★" value={row.target_sr ?? ''} onChange={event => updateRow(index, { target_sr: event.target.value })} />
          <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => onChange(current => current.filter((_, rowIndex) => rowIndex !== index))} aria-label="Remove difficulty"><X size={14} /></button>
        </div>
      ))}
      <button type="button" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => onChange(current => [...current, createManualGuestDifficulty()])}>
        <Plus size={13} />{addLabel}
      </button>
    </>
  );
}
