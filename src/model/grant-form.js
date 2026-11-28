// Rules for the grant form: which permissions a resource kind offers, when column and row limits apply,
// and how a draft becomes snapshot records. Final validation still runs through snapshot.mjs in the worker.

/** Same lists as the `permissions` table in site/grants.mjs (checked by test/ui-grant-form.test.mjs). */
export const permissionsByType = {
  catalog: ['ALTER', 'CREATE_DATABASE', 'DESCRIBE', 'DROP'],
  database: ['ALTER', 'CREATE_TABLE', 'DESCRIBE', 'DROP'],
  table: ['ALTER', 'DELETE', 'DESCRIBE', 'DROP', 'INSERT', 'SELECT'],
  view: ['DESCRIBE', 'DROP', 'SELECT'],
  udf: ['ALTER', 'DESCRIBE', 'DROP', 'EXECUTE'],
  tableLink: ['DESCRIBE', 'DROP'],
  databaseLink: ['DESCRIBE', 'DROP'],
  catalogLink: ['ALTER', 'CREATE_DATABASE', 'DESCRIBE', 'DROP'],
  location: ['DATA_LOCATION_ACCESS'],
  lfTag: ['ALTER', 'DROP', 'DESCRIBE', 'ASSOCIATE', 'GRANT_WITH_LF_TAG_EXPRESSION', 'MANAGE_TAG_POLICY'],
  lfTagExpression: ['ALTER', 'DROP', 'DESCRIBE', 'GRANT_WITH_LF_TAG_EXPRESSION'],
  rlsPolicy: ['ALTER', 'DROP', 'DESCRIBE', 'ASSOCIATE'],
  filter: ['DESCRIBE', 'DROP'],
};

const order = ['SELECT', 'DESCRIBE', 'INSERT', 'DELETE', 'ALTER', 'DROP', 'CREATE_TABLE', 'CREATE_DATABASE', 'EXECUTE',
  'DATA_LOCATION_ACCESS', 'ASSOCIATE', 'GRANT_WITH_LF_TAG_EXPRESSION', 'MANAGE_TAG_POLICY'];
const sorted = list => [...list].sort((a, b) => order.indexOf(a) - order.indexOf(b));

/** Resource kinds the form offers, mapped to snapshot selector types. */
export const resourceKinds = ['table', 'database', 'allTables', 'tagPolicy', 'other'];

export function emptyDraft(principalId = '') {
  return {
    principalId, kind: 'table', resourceId: '', expressionId: '', permissions: ['SELECT'], grantable: false,
    columnsMode: 'all', columns: [], rowsMode: 'all', predicate: '', filterId: '',
  };
}

export function resourceFor(draft, snapshot) {
  if (draft.kind === 'tagPolicy') return undefined;
  return (snapshot.resources ?? []).find(item => item.id === draft.resourceId);
}

export function candidates(kind, snapshot) {
  const resources = snapshot.resources ?? [];
  if (kind === 'table') return resources.filter(item => ['table', 'view'].includes(item.type));
  if (kind === 'database' || kind === 'allTables') return resources.filter(item => item.type === 'database');
  if (kind === 'other') return resources.filter(item => !['table', 'view', 'database'].includes(item.type));
  return [];
}

export function allowedPermissions(draft, snapshot) {
  if (draft.kind === 'allTables' || draft.kind === 'tagPolicy') return sorted([...permissionsByType.table, 'ALL']);
  if (draft.kind === 'database') return sorted([...permissionsByType.database, 'ALL']);
  const resource = resourceFor(draft, snapshot);
  const list = permissionsByType[resource?.type ?? (draft.kind === 'table' ? 'table' : '')] ?? [];
  return list.length ? sorted([...list, 'ALL']) : [];
}

/** Column and row limits exist only for one named table granted SELECT and nothing else. */
export function limitsAllowed(draft) {
  return draft.kind === 'table' && draft.permissions.length === 1 && draft.permissions[0] === 'SELECT';
}

export function hasLimits(draft) {
  return draft.columnsMode !== 'all' || draft.rowsMode !== 'all';
}

/**
 * Problems that block submission, each with the fixes the form offers inline.
 * `warnings` do not block: the simulator will report the matching unknown.
 */
export function draftIssues(draft, snapshot) {
  const issues = [];
  const warnings = [];
  if (!draft.principalId) issues.push({ field: 'principalId', code: 'app.grant.issue.principal' });
  if (draft.kind === 'tagPolicy' ? !draft.expressionId : !draft.resourceId) issues.push({ field: 'resource', code: 'app.grant.issue.resource' });
  if (!draft.permissions.length) issues.push({ field: 'permissions', code: 'app.grant.issue.permissions' });
  const allowed = allowedPermissions(draft, snapshot);
  const invalid = draft.permissions.filter(permission => !allowed.includes(permission));
  if (invalid.length) issues.push({ field: 'permissions', code: 'app.grant.issue.permissionNotForResource', params: { permissions: invalid.join(', ') }, fixes: ['dropInvalid'] });
  if (hasLimits(draft) && !limitsAllowed(draft)) {
    const extra = draft.permissions.filter(permission => permission !== 'SELECT');
    issues.push({
      field: 'limits',
      code: draft.kind !== 'table' ? 'app.grant.issue.limitsNeedTable' : 'app.grant.issue.limitsNeedSelectOnly',
      params: { permissions: extra.join(', ') },
      fixes: [...(draft.kind === 'table' && draft.permissions.includes('SELECT') && extra.length ? ['keepSelectOnly'] : []), 'clearLimits'],
    });
  }
  if (limitsAllowed(draft)) {
    if (draft.columnsMode !== 'all' && !draft.columns.length) issues.push({ field: 'columns', code: 'app.grant.issue.columns' });
    if (draft.rowsMode === 'filter' && !draft.predicate.trim()) issues.push({ field: 'predicate', code: 'app.grant.issue.predicate' });
    if (draft.rowsMode === 'existing' && !draft.filterId) issues.push({ field: 'filterId', code: 'app.grant.issue.filter' });
  }
  if (draft.grantable && limitsAllowed(draft) && draft.columnsMode === 'exclude') {
    issues.push({ field: 'grantable', code: 'app.grant.issue.grantableExclude', fixes: ['noGrantable'] });
  } else if (draft.grantable && limitsAllowed(draft) && draft.columnsMode === 'include') {
    warnings.push({ field: 'grantable', code: 'app.grant.warn.grantableInclude' });
  }
  return { issues, warnings };
}

export function applyFix(draft, fix, snapshot) {
  if (fix === 'keepSelectOnly') return { ...draft, permissions: ['SELECT'] };
  if (fix === 'clearLimits') return { ...draft, columnsMode: 'all', columns: [], rowsMode: 'all', predicate: '', filterId: '' };
  if (fix === 'noGrantable') return { ...draft, grantable: false };
  if (fix === 'dropInvalid') {
    const allowed = allowedPermissions(draft, snapshot);
    return { ...draft, permissions: draft.permissions.filter(permission => allowed.includes(permission)) };
  }
  return draft;
}

export function uniqueId(base, snapshot) {
  const taken = new Set();
  for (const value of Object.values(snapshot)) {
    if (Array.isArray(value)) for (const item of value) if (typeof item?.id === 'string') taken.add(item.id);
  }
  const stem = String(base || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
  if (!taken.has(stem)) return stem;
  for (let n = 2; ; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
}

/**
 * Records for a valid draft. A new row condition becomes a data filter record; the caller decides
 * whether both go into the scenario or only into one simulation request.
 */
export function draftRecords(draft, snapshot) {
  const grant = { id: uniqueId(`g-${draft.principalId}-${draft.resourceId || draft.expressionId}`, snapshot), principalId: draft.principalId };
  if (draft.kind === 'table' || draft.kind === 'database' || draft.kind === 'other') grant.selector = { type: 'named', resourceId: draft.resourceId };
  else if (draft.kind === 'allTables') grant.selector = { type: 'allTables', databaseId: draft.resourceId };
  else {
    const expression = (snapshot.expressions ?? []).find(item => item.id === draft.expressionId);
    grant.selector = { type: 'tagPolicy', catalogId: expression?.catalogId, resourceType: 'table', expressionId: draft.expressionId };
  }
  grant.permissions = [...draft.permissions];
  if (draft.grantable) grant.grantable = [...draft.permissions];
  let filter;
  if (limitsAllowed(draft)) {
    const columns = draft.columnsMode === 'all' ? undefined : { [draft.columnsMode]: [...draft.columns] };
    if (draft.rowsMode === 'filter') {
      filter = { id: uniqueId(`f-${draft.resourceId}`, { ...snapshot, grants: [...(snapshot.grants ?? []), grant] }), tableId: draft.resourceId, ...(columns ? { columns } : {}), predicate: draft.predicate.trim() };
      grant.filterId = filter.id;
    } else if (draft.rowsMode === 'existing') {
      grant.filterId = draft.filterId;
    } else if (columns) {
      grant.columns = columns;
    }
  }
  return { grant, filter };
}

/** Whether an existing grant record round-trips through the form; others stay JSON-only. */
export function formEditable(grant) {
  const extraKeys = Object.keys(grant).filter(key => !['id', 'principalId', 'selector', 'permissions', 'grantable', 'columns', 'filterId'].includes(key));
  return extraKeys.length === 0 && ['named', 'allTables', 'tagPolicy'].includes(grant.selector?.type);
}
