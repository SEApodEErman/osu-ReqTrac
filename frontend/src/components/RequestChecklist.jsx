import React from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';

export default function RequestChecklist({ items, categories, onChange }) {
  const update = (id, patch) => onChange(current => current.map(item => item.id === id ? { ...item, ...patch } : item));
  const move = (id, direction) => onChange(current => {
    const index = current.findIndex(item => item.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= current.length) return current;
    const next = [...current];
    next.splice(index, 1);
    next.splice(target, 0, current[index]);
    return next;
  });
  const complete = items.filter(item => item.checked).length;

  return (
    <div className="field">
      <span className="field-label">Checklist{items.length ? ` · ${complete}/${items.length} done` : ''}</span>
      {items.map((item, index) => (
        <div key={item.id} className="checklist-item">
          <input type="checkbox" checked={item.checked} onChange={event => update(item.id, { checked: event.target.checked })} aria-label={`Mark task ${index + 1} complete`} />
          <input type="text" className="input input-sm" maxLength={240} value={item.label} placeholder="Task name" onChange={event => update(item.id, { label: event.target.value })} aria-label={`Task ${index + 1} name`} />
          <div className="view-actions">
            <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={index === 0} onClick={() => move(item.id, -1)} aria-label={`Move task ${index + 1} up`}><ArrowUp size={13} /></button>
            <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={index === items.length - 1} onClick={() => move(item.id, 1)} aria-label={`Move task ${index + 1} down`}><ArrowDown size={13} /></button>
            <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => onChange(current => current.filter(row => row.id !== item.id))} aria-label={`Remove task ${index + 1}`}><X size={13} /></button>
          </div>
          <select
            className="input input-sm checklist-category"
            value={item.category_id ?? ''}
            onChange={event => update(item.id, { category_id: event.target.value ? Number(event.target.value) : null })}
            aria-label={`Task ${index + 1} category`}
          >
            <option value="">No category</option>
            {item.category_id && !categories.some(category => category.id === item.category_id) && (
              <option value={item.category_id}>{item.category_name || 'Archived category'}</option>
            )}
            {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </div>
      ))}
      <button type="button" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={items.length >= 200} onClick={() => onChange(current => [
        ...current, { id: crypto.randomUUID(), label: '', checked: false, category_id: null },
      ])}><Plus size={14} />Add task</button>
    </div>
  );
}
