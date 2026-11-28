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
const expression = value => object(value) && Object.keys(value).length > 0
  && Object.keys(value).length <= 50
  && Object.values(value).every(values => strings(values) && values.length > 0 && values.length <= 100);

function inspect(value, path, depth) {
  if (depth > 40) throw new Error(`${path} 的嵌套层级超过 40`);
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`${path} 必须是有限数值`);
  if (Array.isArray(value)) return value.forEach((item, index) => inspect(item, `${path}[${index}]`, depth + 1));
  if (!object(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (dictionaryKeys.has(key)) throw new Error(`${path}.${key} 是保留的 JSON 对象键`);
    inspect(item, `${path}.${key}`, depth + 1);
  }
}

export const maxSnapshotBytes = () => 2 * 1024 * 1024;

export function validateSnapshot(snapshot) {
  const errors = [];
  const expect = (ok, path, message) => {
    if (!ok && errors.length < 60) errors.push(`${path} ${message}`);
  };
  if (!object(snapshot)) return ['快照必须是 JSON 对象'];
  try {
    inspect(snapshot, '快照', 0);
  } catch (error) {
    return [error.message];
  }
  expect(snapshot.schemaVersion === 1, 'schemaVersion', '必须为 1');
  const byResourceId = new Map();
  for (const name of collections) {
    const records = snapshot[name];
    if (records === undefined && !['resources', 'principals', 'grants'].includes(name)) continue;
    expect(Array.isArray(records), name, '必须是数组');
    if (!Array.isArray(records)) continue;
    expect(records.length <= 2000, name, '最多允许 2000 条记录');
    const ids = new Set();
    records.forEach((record, index) => {
      const path = `${name}[${index}]`;
      expect(object(record), path, '必须是对象');
      if (!object(record)) return;
      expect(string(record.id) && !dictionaryKeys.has(record.id) && !ids.has(record.id), path + '.id', '必须是唯一且非保留的非空字符串');
      ids.add(record.id);
      if (name === 'resources') byResourceId.set(record.id, record);
      for (const key of ['predicate', 'viewPredicate']) {
        if (record[key] !== undefined) {
          expect(typeof record[key] === 'string' && record[key].length <= 4096, path + '.' + key, '必须是至多 4096 字符的字符串');
        }
      }
      if (['resources', 'principals', 'lfTags'].includes(name)) {
        expect(string(record.account), path + '.account', '必须是非空字符串');
        if (name !== 'lfTags') expect(string(record.type), path + '.type', '必须是非空字符串');
      }
      if (name === 'resources' || name === 'lfTags') {
        expect(string(record.region), path + '.region', '必须是非空字符串');
        expect(string(record.name), path + '.name', '必须是非空字符串');
      }
      if (name === 'resources') {
        expect(resourceTypes.includes(record.type), path + '.type', '不是受支持的资源类型');
      }
      if (name === 'resources' || name === 'locations') {
        if (record.columns !== undefined) {
          const columns = new Set();
          const valid = Array.isArray(record.columns) && record.columns.length <= 1000 && record.columns.every(column => {
            if (!object(column) || !string(column.name) || dictionaryKeys.has(column.name)
              || !string(column.type) || columns.has(column.name)) return false;
            columns.add(column.name);
            return ['path', 'nestedPath'].every(key => column[key] === undefined || strings(column[key]));
          });
          expect(valid, path + '.columns', '必须是带唯一 name 和 type 的列对象数组');
        }
        if (record.baseTables !== undefined) {
          expect(Array.isArray(record.baseTables) && record.baseTables.every(base =>
            string(base) || object(base) && string(base.tableId)
            && (base.columns === undefined || strings(base.columns))
            && (base.conditionColumns === undefined || strings(base.conditionColumns))),
          path + '.baseTables', '必须是底表 ID 或含 tableId 与列 ID 数组的对象列表');
        }
      }
      if (name === 'grants') {
        expect(string(record.principalId), path + '.principalId', '必须是非空字符串');
        expect(strings(record.permissions) && record.permissions.length > 0, path + '.permissions', '必须是非空的权限名称数组');
        if (record.grantable !== undefined) expect(strings(record.grantable), path + '.grantable', '必须是权限名称数组');
      }
      if (name === 'grants' || record.selector !== undefined) {
        const selector = record.selector;
        expect(object(selector) && selectorTypes.includes(selector.type), path + '.selector', '不是受支持的选择器');
        if (object(selector)) {
          const required = { named: 'resourceId', allTables: 'databaseId', anyTable: 'catalogId' }[selector.type];
          if (required) expect(string(selector[required]), path + '.selector.' + required, '必须是非空字符串');
          if (selector.type === 'tagPolicy') {
            expect(string(selector.expressionId) || object(selector.expression), path + '.selector', '需要标签表达式或 expressionId');
          }
          if (selector.expression !== undefined) {
            expect(expression(selector.expression), path + '.selector.expression', '需要 1–50 个标签键，每个键包含 1–100 个候选值');
          }
        }
      }
      if (name === 'expressions' && record.expression !== undefined) {
        expect(expression(record.expression), path + '.expression', '需要 1–50 个标签键，每个键包含 1–100 个候选值');
      }
      if (record.condition !== undefined) {
        expect(object(record.condition), path + '.condition', '必须是条件对象');
        if (record.condition?.tags !== undefined) expect(expression(record.condition.tags), path + '.condition.tags', '需要标签键与候选值数组');
      }
      if (name === 'rlsPolicies' && record.attachmentColumns !== undefined) {
        expect(Array.isArray(record.attachmentColumns) && record.attachmentColumns.every(column =>
          object(column) && string(column.name) && string(column.type)
          && (column.path === undefined || strings(column.path))),
        path + '.attachmentColumns', '必须是含 name 与 type 的列对象数组');
      }
      if (name === 'grants' || name === 'filters') {
        if (record.columns !== undefined) {
          const selection = record.columns;
          expect(object(selection)
            && (Object.hasOwn(selection, 'include') !== Object.hasOwn(selection, 'exclude'))
            && strings(selection.include ?? selection.exclude), path + '.columns', '需要 include 或 exclude 字符串数组');
        }
      }
      for (const key of ['groups', 'memberships', 'referenceTableIds']) {
        if (record[key] !== undefined) expect(strings(record[key]), path + '.' + key, '必须是 ID 数组');
      }
      for (const key of ['prefix', 'path', 's3Uri', 'location', 'locationUri', 'arn']) {
        if (record[key] !== undefined) expect(string(record[key]), path + '.' + key, '必须是非空字符串');
      }
      if (name === 'iam') {
        for (const field of ['action', 'principalId', 'resource']) expect(string(record[field]), path + '.' + field, '必须为非空字符串');
        if (record.status !== undefined) expect(statuses.includes(record.status), path + '.status', '不是受支持的 IAM 状态');
        if (record.policies !== undefined) {
          expect(object(record.policies), path + '.policies', '必须是对象');
          for (const policyName of ['scp', 'rcp']) {
            const policy = record.policies?.[policyName];
            if (policy !== undefined) expect(object(policy) && (policy.levels === undefined || Array.isArray(policy.levels)), path + '.policies.' + policyName, '必须是组织策略对象，levels 必须是数组');
          }
        }
        expect(record.status !== undefined || record.policies !== undefined, path, '需要 status 或 policies');
        if (record.context !== undefined) expect(object(record.context), path + '.context', '必须是对象');
      }
    });
  }
  if (Array.isArray(snapshot.resources)) snapshot.resources.forEach((resource, index) => {
    if (!object(resource)) return;
    const paths = [resource.parentId, resource.catalogId].filter(id => id !== undefined && id !== resource.id);
    expect(resource.parentId !== resource.id, `resources[${index}].parentId`, '不能指向自身');
    for (const id of paths) {
      const ancestor = byResourceId.get(id);
      expect(ancestor && ancestor.account === resource.account && ancestor.region === resource.region,
        `resources[${index}].${id === resource.parentId ? 'parentId' : 'catalogId'}`, '必须引用同账号、同区域内的对象');
    }
    const visited = new Set([resource.id]);
    let current = resource;
    while (current) {
      const id = current.parentId ?? (current.catalogId === current.id ? undefined : current.catalogId);
      if (!id) break;
      if (visited.has(id)) {
        expect(false, `resources[${index}].parentId`, '形成了父级循环引用');
        break;
      }
      visited.add(id);
      current = byResourceId.get(id);
    }
  });
  if (snapshot.completeness !== undefined) {
    expect(object(snapshot.completeness), 'completeness', '必须是对象');
    for (const [key, state] of Object.entries(snapshot.completeness ?? {})) {
      expect(completenessValues.includes(state) || object(state) && Object.values(state).every(item => completenessValues.includes(item)),
        'completeness.' + key, '需要 complete、partial 或 unknown（可按资源划分）');
    }
  }
  if (snapshot.samples !== undefined) {
    expect(object(snapshot.samples) && Object.values(snapshot.samples).every(rows =>
      Array.isArray(rows) && rows.length <= 1000 && rows.every(object)),
    'samples', '必须为按资源 ID 索引的样本行数组，每个表最多 1000 行');
  }
  return errors;
}

export function parseSnapshot(text) {
  if (new TextEncoder().encode(text).length > maxSnapshotBytes()) throw new Error('快照大小超过 2 MiB');
  let snapshot;
  try {
    snapshot = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`JSON 语法错误：${error.message}`);
  }
  const errors = validateSnapshot(snapshot);
  if (errors.length) throw new Error(errors.join('\n'));
  return snapshot;
}
