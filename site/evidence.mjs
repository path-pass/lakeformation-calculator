export function recordIds(records) {
  return [...new Set(records.filter(id => typeof id === 'string' && id.length))];
}

export function evidenceId(code, records, ...scope) {
  return code + '|' + JSON.stringify([records, ...scope]);
}
