import React, { useState } from 'react';
import { Bookmark, Pencil, Trash2 } from 'lucide-react';
import Dialog from './ui/Dialog';

export default function FilterPresets({ presets, totalPresets, view, onApply, onChange }) {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [name, setName] = useState('');
  const [includeSearch, setIncludeSearch] = useState(false);
  const [error, setError] = useState('');
  const close = () => {
    setOpen(false);
    setEditingId(null);
    setName('');
    setIncludeSearch(false);
    setError('');
  };
  const atLimit = totalPresets >= 40;
  const save = (event) => {
    event.preventDefault();
    const label = name.trim();
    if (!label || (!editingId && atLimit)) return;
    if (presets.some(preset => preset.id !== editingId && preset.name.toLowerCase() === label.toLowerCase())) {
      setError('This category already has a view with that name.');
      return;
    }
    if (editingId) {
      onChange(current => current.map(preset => preset.id === editingId ? { ...preset, name: label } : preset));
    } else {
      const { search, status, priority, tag, due, sync, sortBy, sortOrder } = view;
      if (includeSearch && search.length > 500) {
        setError('Saved searches can contain up to 500 characters.');
        return;
      }
      const filters = { status, priority, tag, due, sync, sortBy, sortOrder };
      if (includeSearch) filters.search = search;
      const preset = { id: crypto.randomUUID(), name: label, filters };
      onChange(current => [...current, preset]);
    }
    setEditingId(null);
    setName('');
    setIncludeSearch(false);
    setError('');
  };

  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}><Bookmark size={15} />Saved views</button>
      {open && <Dialog title="Saved views" size="md" onClose={close}>
        <div className="form-section">
          {presets.map(preset => (
            <div key={preset.id} className="view-actions">
              <button type="button" className="btn btn-secondary" onClick={() => { onApply(preset.filters); close(); }}>{preset.name}</button>
              <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Rename ${preset.name}`} onClick={() => { setEditingId(preset.id); setName(preset.name); setError(''); }}><Pencil size={14} /></button>
              <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Delete ${preset.name}`} onClick={() => {
                onChange(current => current.filter(item => item.id !== preset.id));
                if (editingId === preset.id) { setEditingId(null); setName(''); }
              }}><Trash2 size={14} /></button>
            </div>
          ))}
          <form className="field" onSubmit={save}>
            <label className="field-label" htmlFor="preset-name">{editingId ? 'Rename view' : 'Save current filters and sort'}</label>
            <input id="preset-name" className="input" value={name} maxLength={60} onChange={event => { setName(event.target.value); setError(''); }} />
            {!editingId && !!view.search.trim() && (
              <label className="checkbox"><input type="checkbox" checked={includeSearch} onChange={event => setIncludeSearch(event.target.checked)} />Include search text</label>
            )}
            {error && <span role="alert" className="field-error">{error}</span>}
            {atLimit && !editingId && <span className="field-hint">You’ve reached the limit of 40 saved views.</span>}
            <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={!name.trim() || (!editingId && atLimit)}>{editingId ? 'Rename' : 'Save view'}</button>
          </form>
        </div>
      </Dialog>}
    </>
  );
}
