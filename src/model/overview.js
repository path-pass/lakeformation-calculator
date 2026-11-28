// Groups a simulation result into the "what permissions do they have" table: Catalog, databases, tables, other objects.
import { normalStatus } from './evidence.js';

const tableTypes = new Set(['table', 'view', 'tableLink']);
const databaseTypes = new Set(['database', 'databaseLink']);
const catalogTypes = new Set(['catalog', 'catalogLink']);

function strongest(statuses) {
  if (statuses.includes('allow')) return 'allow';
  if (statuses.includes('unknown')) return 'unknown';
  return 'deny';
}

function selectScope(item) {
  const columns = Object.values(item.rows?.columns ?? {});
  if (!columns.length) return undefined;
  const visible = columns.filter(column => column.status === 'allow');
  return {
    total: columns.length,
    visible: visible.length,
    unknown: columns.filter(column => column.status === 'unknown').length,
    // Undetermined rows (the calculation's rowRange) count as limited too: they are never shown as the whole table.
    rowLimited: visible.some(column => column.rowRange !== 'known' || column.predicate !== undefined && column.predicate !== 'TRUE'),
  };
}

export function overview(result, snapshot, { databaseId } = {}) {
  const byId = new Map((snapshot.resources ?? []).map(item => [item.id, item]));
  const parentOf = id => byId.get(id)?.parentId;
  const entries = (result?.resources ?? []).filter(item => {
    if (!databaseId) return true;
    const id = item.resource.id;
    return id === databaseId || parentOf(id) === databaseId;
  }).map(item => {
    const permissions = Object.entries(item.permissions ?? {}).map(([name, value]) => ({
      name,
      status: normalStatus(value.status),
      grantable: value.grantable ? normalStatus(value.grantable.status) : undefined,
    }));
    const overall = permissions.length
      ? strongest(permissions.map(permission => permission.status))
      : normalStatus(item.missing?.status ?? 'deny');
    const scope = selectScope(item);
    const select = permissions.find(permission => permission.name === 'SELECT');
    if (select && select.status === 'allow' && scope && (scope.visible < scope.total || scope.rowLimited)) select.partial = true;
    return { resource: item.resource, permissions, overall, scope, parentId: item.resource.parentId };
  });
  const shown = entries.filter(entry => entry.overall === 'allow');
  const hidden = entries.filter(entry => entry.overall !== 'allow');
  const group = (list, test) => list.filter(entry => test(entry.resource.type));
  const section = list => {
    const out = [];
    for (const entry of list) {
      const parent = entry.parentId && byId.get(entry.parentId);
      const key = parent?.id ?? '';
      let bucket = out.find(item => item.parentId === key);
      if (!bucket) out.push(bucket = { parentId: key, parentName: parent?.name ?? parent?.id, entries: [] });
      bucket.entries.push(entry);
    }
    return out;
  };
  const build = list => ({
    catalogs: group(list, type => catalogTypes.has(type)),
    databases: section(group(list, type => databaseTypes.has(type))),
    tables: section(group(list, type => tableTypes.has(type))),
    others: group(list, type => !catalogTypes.has(type) && !databaseTypes.has(type) && !tableTypes.has(type)),
  });
  return {
    withPermissions: build(shown),
    all: build(entries),
    shownCount: shown.length,
    hidden: {
      total: hidden.length,
      unknown: hidden.filter(entry => entry.overall === 'unknown').length,
      deny: hidden.filter(entry => entry.overall === 'deny').length,
    },
  };
}
