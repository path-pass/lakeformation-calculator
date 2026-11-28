const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.length > 0;

function isValueList(values) {
  return Array.isArray(values) && values.length >= 1 && values.length <= 100 && values.every(isText);
}

export function isTagExpression(value) {
  if (!isObject(value)) return false;
  const entries = Object.entries(value);
  return entries.length >= 1 && entries.length <= 50 && entries.every(([key, values]) => isText(key) && isValueList(values));
}

export function isLfTagValue(value) {
  return isText(value) || isValueList(value);
}

export function isLfTags(value) {
  return isObject(value) && Object.entries(value).every(([key, tags]) => isText(key) && isLfTagValue(tags));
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
