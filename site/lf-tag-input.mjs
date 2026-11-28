const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.length > 0;

function isValueList(values) {
  return Array.isArray(values) && values.length >= 1 && values.length <= 100 && values.every(isText);
}

export function foldedDuplicate(value) {
  const seen = new Set();
  for (const key of Object.keys(value ?? {})) {
    const folded = key.toLowerCase();
    if (seen.has(folded)) return key;
    seen.add(folded);
  }
}

export const normalizeTags = tags => Object.fromEntries(Object.entries(tags ?? {}).map(([key, value]) => [
  key.toLowerCase(), isLfTagValue(value) ? (Array.isArray(value) ? value : [value]).map(item => item.toLowerCase()) : undefined,
]));

export function tagChecks(expression, tags, overrides = {}) {
  return Object.entries(expression).map(([key, wanted]) => {
    const values = Object.hasOwn(overrides, key) ? overrides[key] : Object.hasOwn(tags, key) ? tags[key] : undefined;
    if (!values) return 'unknown';
    return values.some(value => wanted.includes('*') || wanted.includes(value)) ? 'allow' : 'deny';
  });
}

export function isTagExpression(value, { caseSensitive = false } = {}) {
  if (!isObject(value)) return false;
  const entries = Object.entries(value);
  return (caseSensitive || foldedDuplicate(value) === undefined) && entries.length >= 1 && entries.length <= 50 && entries.every(([key, values]) => isText(key) && isValueList(values));
}

export function isLfTagValue(value) {
  return isText(value) || isValueList(value);
}

export function isLfTags(value) {
  return isObject(value) && !foldedDuplicate(value) && Object.entries(value).every(([key, tags]) => isText(key) && isLfTagValue(tags));
}

export function savedExpression(record) {
  return record?.expression ?? record?.tags ?? record?.body;
}

export function isSavedExpressionRecord(record, collection) {
  return collection === 'expressions' || collection === 'resources' && record?.type === 'lfTagExpression';
}

export function savedExpressionRecords(snapshot) {
  const records = new Map();
  for (const collection of ['resources', 'expressions']) {
    for (const record of snapshot[collection] ?? []) {
      if (isSavedExpressionRecord(record, collection)) records.set(record.id, record);
    }
  }
  return records;
}
