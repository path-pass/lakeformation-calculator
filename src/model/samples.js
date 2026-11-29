// Sample rows in the editor. Cells the user does not edit keep their original JSON value, type and presence;
// only edited cells are encoded from text: blank is "not collected", NULL is SQL NULL, and a quoted JSON string
// ("" or "NULL") is that exact string. Edited numbers and booleans keep the type of the value they replace.

const quoted = value => value === '' || value === 'NULL' || /^".*"$/s.test(value);

/** Rows for editing: each keeps its original object and the text of the cells edited so far. */
export function editRows(rows) {
  return (rows ?? []).map(row => ({ original: row, edits: {} }));
}

export function blankRow() {
  return { original: undefined, edits: {} };
}

/** The text a cell shows: its edit, or its original value written so that it reads back to the same value. */
export function cellText(row, name) {
  if (Object.hasOwn(row.edits, name)) return row.edits[name];
  if (!row.original || !Object.hasOwn(row.original, name)) return '';
  const value = row.original[name];
  if (value === null) return 'NULL';
  if (typeof value === 'string') return quoted(value) ? JSON.stringify(value) : value;
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function decode(text, previous) {
  if (text === '') return { present: false };
  if (text === 'NULL') return { present: true, value: null };
  if (/^".*"$/s.test(text)) {
    try { return { present: true, value: JSON.parse(text) }; } catch { /* Not a JSON string: keep the text. */ }
  }
  if (typeof previous === 'number' && text.trim() !== '' && Number.isFinite(Number(text))) return { present: true, value: Number(text) };
  if (typeof previous === 'boolean' && ['true', 'false'].includes(text)) return { present: true, value: text === 'true' };
  return { present: true, value: text };
}

/** The sample rows to save. */
export function samplesFromEdits(rows) {
  return rows.map(row => {
    const out = row.original ? structuredClone(row.original) : {};
    for (const [name, text] of Object.entries(row.edits)) {
      const { present, value } = decode(text, row.original?.[name]);
      if (present) out[name] = value;
      else delete out[name];
    }
    return out;
  });
}
