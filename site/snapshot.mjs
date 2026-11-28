import { DiagnosticError, msg, parseJson } from './diagnostics.mjs';
import { foldedDuplicate, isLfTags, isLfTagValue, isSavedExpressionRecord, isTagExpression } from './lf-tag-input.mjs';
import { MAX_MATCH_LENGTH } from './matching.mjs';
import { isBoundedColumnType } from './rows.mjs';
import { simulationBudgetError, simulationWork } from './work-budget.mjs';
import { catalogIdFor, locationPrefix } from './resource-facts.mjs';

const collections = [
  'resources', 'principals', 'grants', 'filters', 'expressions', 'optIns', 'shares', 'locations',
  'rlsPolicies', 'rlsAttachments', 'iam', 'accounts', 'lfTags',
];
const resourceTypes = [
  'catalog', 'database', 'table', 'view', 'udf', 'tableLink', 'databaseLink', 'catalogLink',
  'location', 'lfTag', 'lfTagExpression', 'rlsPolicy', 'filter',
];
const selectorTypes = ['named', 'allTables', 'anyTable', 'tagPolicy'];
const statuses = ['allow', 'deny', 'unknown', 'notApplicable'];
const completenessValues = ['complete', 'partial', 'unknown'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string' && value.length > 0;
const strings = value => Array.isArray(value) && value.every(string);
const dictionaryKeys = new Set(['__proto__', 'constructor', 'prototype']);
function inspect(value, path, depth) {
  if (depth > 40) throw new DiagnosticError(msg('input.field.depth', { path, limit: 40 }));
  if (typeof value === 'number' && !Number.isFinite(value)) throw new DiagnosticError(msg('input.field.finite', { path }));
  if (Array.isArray(value)) return value.forEach((item, index) => inspect(item, `${path}[${index}]`, depth + 1));
  if (!object(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (dictionaryKeys.has(key)) throw new DiagnosticError(msg('input.field.reserved', { path: path + '.' + key }));
    inspect(item, `${path}.${key}`, depth + 1);
  }
}

export const maxSnapshotBytes = () => 2 * 1024 * 1024;

export function validateSnapshot(snapshot) {
  const errors = [];
  const expect = (ok, path, code, params) => {
    if (!ok && errors.length < 60) errors.push(msg('input.field.' + code, { path, ...params }));
  };
  function matchInputs(value, path) {
    if (typeof value === 'string') {
      expect(value.length <= MAX_MATCH_LENGTH, path, 'comparisonLength', { limit: MAX_MATCH_LENGTH });
    } else if (Array.isArray(value)) {
      value.forEach((entry, index) => matchInputs(entry, `${path}[${index}]`));
    } else if (object(value)) {
      for (const [key, entry] of Object.entries(value)) matchInputs(entry, `${path}.${key}`);
    }
  }
  function checkTagKeys(value, path) {
    if (!object(value)) return;
    const duplicate = foldedDuplicate(value);
    if (duplicate !== undefined) expect(false, path + '.' + duplicate, 'duplicateTagKey');
  }
  function tagAssignments(value, path) {
    checkTagKeys(value, path);
    if (value === undefined || isLfTags(value)) return;
    if (!object(value)) expect(false, path, 'tagAssignments');
    else for (const [key, entry] of Object.entries(value)) {
      expect(string(key) && isLfTagValue(entry), path + '.' + key, 'tagValue');
    }
  }
  function columnTypes(columns, path) {
    if (Array.isArray(columns)) columns.forEach((column, index) => {
      if (object(column) && string(column.type)) expect(isBoundedColumnType(column.type),
        `${path}[${index}].type`, 'glueType');
    });
  }
  if (!object(snapshot)) return [msg('input.snapshotObject')];
  try {
    inspect(snapshot, 'snapshot', 0);
  } catch (error) {
    if (error instanceof DiagnosticError) return error.issues;
    throw error;
  }
  expect(snapshot.schemaVersion === 1, 'schemaVersion', 'version');
  const ids = new Set();
  const byResourceId = new Map();
  for (const name of collections) {
    const records = snapshot[name];
    if (records === undefined && !['resources', 'principals', 'grants'].includes(name)) continue;
    expect(Array.isArray(records), name, 'array');
    if (!Array.isArray(records)) continue;
    expect(records.length <= 2000, name, 'records');
    records.forEach((record, index) => {
      const path = `${name}[${index}]`;
      expect(object(record), path, 'object');
      if (!object(record)) return;
      for (const key of ['name', 'account', 'region']) {
        if (record[key] !== undefined) expect(string(record[key]), path + '.' + key, 'string');
      }
      for (const key of ['parentId', 'catalogId', 'targetId', 'locationId', 'filterId', 'policyId', 'shareId', 'upstreamId']) {
        if (record[key] !== undefined) expect(string(record[key]), path + '.' + key, 'id');
      }
      expect(string(record.id) && !dictionaryKeys.has(record.id) && !ids.has(record.id), path + '.id', 'uniqueId');
      ids.add(record.id);
      if (name === 'resources') byResourceId.set(record.id, record);
      for (const key of ['predicate', 'viewPredicate']) {
        if (record[key] !== undefined) {
          expect(typeof record[key] === 'string' && record[key].length <= 4096, path + '.' + key, 'predicateLength');
        }
      }
      if (['resources', 'principals', 'lfTags'].includes(name)) {
        expect(string(record.account), path + '.account', 'string');
        if (name !== 'lfTags') expect(string(record.type), path + '.type', 'string');
      }
      if (name === 'resources' || name === 'lfTags') {
        expect(string(record.region), path + '.region', 'string');
        expect(string(record.name), path + '.name', 'string');
      }
      if (name === 'resources') {
        expect(resourceTypes.includes(record.type), path + '.type', 'resourceType');
      }
      if (name === 'locations' && record.columns !== undefined) {
        expect(false, path + '.columns', 'locationColumns');
      }
      if (name === 'resources') {
        if (record.columns !== undefined) {
          const columns = new Set();
          const valid = Array.isArray(record.columns) && record.columns.length <= 1000 && record.columns.every(column => {
            if (!object(column) || !string(column.name) || dictionaryKeys.has(column.name)
              || !string(column.type) || columns.has(column.name)) return false;
            columns.add(column.name);
            return ['path', 'nestedPath'].every(key => column[key] === undefined || strings(column[key]));
          });
          expect(valid, path + '.columns', 'columns');
          columnTypes(record.columns, path + '.columns');
          if (Array.isArray(record.columns)) record.columns.forEach((column, index) =>
            tagAssignments(column?.tags, `${path}.columns[${index}].tags`));
        }
        if (record.baseTables !== undefined) {
          expect(Array.isArray(record.baseTables) && record.baseTables.every(base =>
            string(base) || object(base) && string(base.tableId)
            && (base.columns === undefined || strings(base.columns))
            && (base.conditionColumns === undefined || strings(base.conditionColumns))),
          path + '.baseTables', 'baseTables');
        }
      }
      if (isSavedExpressionRecord(record, name)) {
        for (const field of ['expression', 'tags', 'body']) {
          checkTagKeys(record[field], path + '.' + field);
          if (record[field] !== undefined) expect(isTagExpression(record[field]), path + '.' + field,
            'tagExpression');
        }
      } else if (name === 'resources') {
        tagAssignments(record.tags, path + '.tags');
      }
      if (name === 'grants') {
        expect(string(record.principalId), path + '.principalId', 'string');
        expect(strings(record.permissions) && record.permissions.length > 0, path + '.permissions', 'permissions');
        if (record.grantable !== undefined) expect(strings(record.grantable), path + '.grantable', 'grantable');
      }
      if (name === 'grants' || record.selector !== undefined) {
        const selector = record.selector;
        expect(object(selector) && selectorTypes.includes(selector.type), path + '.selector', 'selector');
        if (object(selector)) {
          const required = { named: 'resourceId', allTables: 'databaseId', anyTable: 'catalogId' }[selector.type];
          if (required) expect(string(selector[required]), path + '.selector.' + required, 'string');
          if (selector.type === 'tagPolicy') {
            expect(string(selector.expressionId) || object(selector.expression), path + '.selector', 'expressionRef');
          }
          if (selector.expression !== undefined) {
            checkTagKeys(selector.expression, path + '.selector.expression');
            expect(isTagExpression(selector.expression), path + '.selector.expression', 'tagExpression');
          }
        }
      }
      if (record.condition !== undefined) {
        expect(object(record.condition), path + '.condition', 'object');
        if (record.condition?.tags !== undefined) expect(isTagExpression(record.condition.tags, { caseSensitive: true }), path + '.condition.tags', 'tagExpression');
      }
      if (name === 'rlsPolicies' && record.attachmentColumns !== undefined) {
        expect(Array.isArray(record.attachmentColumns) && record.attachmentColumns.every(column =>
          object(column) && string(column.name) && string(column.type)
          && (column.path === undefined || strings(column.path))),
        path + '.attachmentColumns', 'attachmentColumns');
        columnTypes(record.attachmentColumns, path + '.attachmentColumns');
      }
      if (name === 'grants' || name === 'filters') {
        if (record.columns !== undefined) {
          const selection = record.columns;
          expect(object(selection)
            && (Object.hasOwn(selection, 'include') !== Object.hasOwn(selection, 'exclude'))
            && strings(selection.include ?? selection.exclude), path + '.columns', 'selectColumns');
        }
      }
      for (const key of ['groups', 'memberships', 'referenceTableIds']) {
        if (record[key] !== undefined) expect(strings(record[key]), path + '.' + key, 'ids');
      }
      if (name === 'shares') {
        if (record.resourceId !== undefined) expect(string(record.resourceId), path + '.resourceId', 'id');
        if (record.resourceIds !== undefined) expect(strings(record.resourceIds), path + '.resourceIds', 'ids');
      }
      for (const key of ['prefix', 'path', 's3Uri', 'location', 'locationUri', 'arn']) {
        if (record[key] !== undefined) expect(string(record[key]) && record[key].length <= MAX_MATCH_LENGTH,
          path + '.' + key, 'pathLength', { limit: MAX_MATCH_LENGTH });
      }
      if (name === 'locations' || name === 'resources' && record.type === 'location') {
        const { conflict } = locationPrefix(record);
        if (conflict) expect(false, path + '.' + conflict, 'locationPrefixConflict');
      }
      if (name === 'iam') {
        matchInputs(record, path);
        for (const field of ['action', 'principalId', 'resource']) expect(string(record[field]), path + '.' + field, 'string');
        if (record.status !== undefined) expect(statuses.includes(record.status), path + '.status', 'iamStatus');
        if (record.reason !== undefined) expect(typeof record.reason === 'string', path + '.reason', 'plainText');
        if (record.policies !== undefined) {
          expect(object(record.policies), path + '.policies', 'object');
          for (const policyName of ['scp', 'rcp']) {
            const policy = record.policies?.[policyName];
            if (policy !== undefined) expect(object(policy) && (policy.levels === undefined || Array.isArray(policy.levels)), path + '.policies.' + policyName, 'organizationPolicy');
          }
        }
        expect(record.status !== undefined || record.policies !== undefined, path, 'iamSource');
        if (record.context !== undefined) expect(object(record.context), path + '.context', 'object');
      }
    });
  }
  function catalogScope(record, path, allowUncollected = false) {
    if (record.catalogId === undefined) return;
    const declared = byResourceId.get(record.catalogId);
    const includeLinks = !allowUncollected && declared?.type === 'catalogLink';
    const implied = catalogIdFor(byResourceId.get(record.parentId), byResourceId, { includeLinks });
    const validCatalog = declared ? (declared.type === 'catalog' || includeLinks)
      && (record.account === undefined || record.account === declared.account)
      && (record.region === undefined || record.region === declared.region) : allowUncollected;
    expect(validCatalog && (!implied || implied === record.catalogId || record.type === 'catalog' && declared === record),
      path + '.catalogId', 'catalogConflict');
  }
  if (Array.isArray(snapshot.rlsPolicies)) snapshot.rlsPolicies.forEach((policy, index) => {
    if (object(policy)) catalogScope(policy, `rlsPolicies[${index}]`, true);
  });
  if (Array.isArray(snapshot.resources)) snapshot.resources.forEach((resource, index) => {
    if (!object(resource)) return;
    const paths = [resource.parentId, resource.catalogId].filter(id => id !== undefined && id !== resource.id);
    expect(resource.parentId !== resource.id, `resources[${index}].parentId`, 'selfParent');
    for (const id of paths) {
      const ancestor = byResourceId.get(id);
      expect(ancestor && ancestor.account === resource.account && ancestor.region === resource.region,
        `resources[${index}].${id === resource.parentId ? 'parentId' : 'catalogId'}`, 'scopeParent');
    }
    catalogScope(resource, `resources[${index}]`);
    const visited = new Set([resource.id]);
    let current = resource;
    while (current) {
      const id = current.parentId ?? (current.catalogId === current.id ? undefined : current.catalogId);
      if (!id) break;
      if (visited.has(id)) {
        expect(false, `resources[${index}].parentId`, 'parentCycle');
        break;
      }
      visited.add(id);
      current = byResourceId.get(id);
    }
  });
  if (snapshot.completeness !== undefined) {
    expect(object(snapshot.completeness), 'completeness', 'object');
    for (const [key, state] of Object.entries(snapshot.completeness ?? {})) {
      expect(completenessValues.includes(state) || object(state) && Object.values(state).every(item => completenessValues.includes(item)),
        'completeness.' + key, 'completeness');
    }
  }
  if (snapshot.samples !== undefined) {
    expect(object(snapshot.samples) && Object.values(snapshot.samples).every(rows =>
      Array.isArray(rows) && rows.length <= 1000 && rows.every(object)),
    'samples', 'samples');
    matchInputs(snapshot.samples, 'samples');
  }
  if (!errors.length) {
    const error = simulationBudgetError(simulationWork(snapshot));
    if (error) errors.push(error);
  }
  return errors;
}

export function parseSnapshot(text) {
  if (new TextEncoder().encode(text).length > maxSnapshotBytes()) throw new DiagnosticError(msg('input.snapshotSize'));
  const snapshot = parseJson(text.replace(/^\uFEFF/, ''));
  const errors = validateSnapshot(snapshot);
  if (errors.length) throw new DiagnosticError(errors);
  return snapshot;
}
