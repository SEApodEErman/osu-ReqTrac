const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

function normalizeChecklist(items) {
  if (!Array.isArray(items) || items.length > 200) {
    throw Object.assign(new Error('A checklist can contain up to 200 tasks.'), { status: 400 });
  }
  const seen = new Set();
  return items.map((item, sortOrder) => {
    const label = typeof item?.label === 'string' ? item.label.trim() : '';
    const category = item?.category_id ?? null;
    if (typeof item?.id !== 'string' || !UUID.test(item.id) || seen.has(item.id.toLowerCase()) || !label || label.length > 240
      || ![0, 1, true, false].includes(item.checked)
      || (category !== null && (!Number.isSafeInteger(category) || category < 1))) {
      throw Object.assign(new Error('Each checklist task needs a unique ID, a name, and a valid category.'), { status: 400 });
    }
    seen.add(item.id.toLowerCase());
    return { id: item.id, label, checked: Number(item.checked), category_id: category, sort_order: sortOrder };
  });
}

async function replaceChecklist(db, requestId, items) {
  await db.run('DELETE FROM request_checklist_items WHERE request_id = ?', requestId);
  for (const item of items) {
    await db.run(`
      INSERT INTO request_checklist_items (id, request_id, category_id, label, checked, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `, item.id, requestId, item.category_id, item.label, item.checked, item.sort_order);
  }
}

module.exports = { normalizeChecklist, replaceChecklist };
