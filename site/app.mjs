import { demoQuery, demoSnapshot } from './demo.mjs';
import { maxSnapshotBytes, parseSnapshot, validateSnapshot } from './snapshot.mjs';
import { simulate } from './simulator.mjs';
import { recordIds } from './evidence.mjs';

const $ = id => document.getElementById(id);
const statusNames = { allow: '允许', deny: '拒绝', unknown: '不确定', notApplicable: '不适用' };
const operations = [
  ['', '查看 LF 有效权限'],
  ['GetDatabase', 'Glue · 读取库'], ['GetDatabases', 'Glue · 列出库'],
  ['GetTable', 'Glue · 读取表'], ['GetTables', 'Glue · 列出表'], ['SearchTables', 'Glue · 搜索表'],
  ['CreateDatabase', 'Glue · 创建库'], ['CreateTable', 'Glue · 创建表'],
  ['UpdateDatabase', 'Glue · 更新库'], ['UpdateTable', 'Glue · 更新表'],
  ['DeleteDatabase', 'Glue · 删除库'], ['DeleteTable', 'Glue · 删除表'],
  ['AthenaSelect', 'Athena · 单表 SELECT'], ['GlueSparkSelect', 'Glue Spark · SELECT'],
  ['S3GetObject', 'S3 · 自带凭证读取'], ['GetTemporaryDataLocationCredentials', 'LF · 文件凭证'],
  ['EmrS3GetObject', 'EMR · 读取 S3'], ['CatalogEntry', 'Athena · 联邦 Catalog 入口'],
  ['EmrExecuteUdf', 'EMR · 执行 governed UDF'],
  ['GrantPermissions', 'LF · 拟议转授'],
  ['CreateLFTagExpression', 'LF · 创建保存表达式'], ['UpdateLFTagExpression', 'LF · 更新保存表达式'],
  ['CreateRLSPolicy', 'LF · 创建 RLS 策略'], ['UpdateRLSPolicy', 'LF · 更新 RLS 策略'],
  ['AttachRLSPolicy', 'LF · 挂载 RLS 策略'], ['DetachRLSPolicy', 'LF · 解除 RLS 挂载'],
  ['ListRLSPolicies', 'LF · 列出 RLS 策略'], ['ListRLSPolicyAttachments', 'LF · 列出 RLS 附件'],
  ['custom', '其它 API（JSON）'],
];
const groups = [
  ['Catalog', ['resources', 'samples']],
  ['Principals', ['principals', 'accounts']],
  ['LF-Tags 与表达式', ['expressions', 'lfTags']],
  ['Grants 与过滤器', ['grants', 'filters', 'rlsPolicies', 'rlsAttachments']],
  ['共享、Hybrid 与 IAM', ['shares', 'optIns', 'locations', 'iam', 'completeness']],
];
const typeNames = {
  catalog: 'Catalog', database: '库', table: '表', view: '视图', udf: 'UDF',
  tableLink: '表链接', databaseLink: '库链接', catalogLink: 'Catalog 链接',
  location: 'S3 位置', lfTag: 'LF-Tag', lfTagExpression: 'LF-Tag 表达式',
  rlsPolicy: 'RLS 策略', filter: '数据过滤器',
};
let snapshot = structuredClone(demoSnapshot);
let result;
let importVersion = 0;

function el(tag, ...children) {
  const node = document.createElement(tag);
  node.append(...children.filter(child => child !== undefined && child !== null));
  return node;
}

function options(select, pairs, preferred = select.value) {
  select.replaceChildren(...pairs.map(([value, label]) => {
    const option = el('option', label);
    option.value = value;
    return option;
  }));
  if (pairs.some(([value]) => value === preferred)) select.value = preferred;
}

function notice(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function split(text) {
  return text.split(',').map(value => value.trim()).filter(Boolean);
}

function snapshotEditor(label, keys, index) {
  const records = keys.reduce((count, key) => count + (Array.isArray(snapshot[key]) ? snapshot[key].length : 0), 0);
  const status = records ? el('small', `${records} 条`) : undefined;
  const panel = el('details', el('summary', label, status));
  if (index === 0) panel.open = true;
  const collections = el('textarea');
  collections.id = `editor-${index}`;
  collections.rows = 8;
  collections.spellcheck = false;
  function refresh() {
    collections.value = JSON.stringify(Object.fromEntries(
      keys.map(key => [key, snapshot[key] ?? (['samples', 'completeness'].includes(key) ? {} : [])]),
    ), null, 2);
  }
  refresh();
  const labelNode = el('label', '编辑分组 JSON');
  labelNode.htmlFor = collections.id;
  const apply = el('button', '应用分组');
  apply.type = 'button';
  apply.addEventListener('click', () => {
    try {
      if (new Blob([collections.value]).size > maxSnapshotBytes()) throw new Error('分组大小超过 2 MiB');
      const patch = JSON.parse(collections.value);
      if (!patch || Array.isArray(patch) || typeof patch !== 'object' || Object.keys(patch).some(key => !keys.includes(key))) {
        throw new Error(`该分组允许编辑 ${keys.join('、')}`);
      }
      const next = { ...snapshot, ...patch };
      const errors = validateSnapshot(next);
      if (errors.length) throw new Error(errors.join('\n'));
      if (new Blob([JSON.stringify(next)]).size > maxSnapshotBytes()) throw new Error('快照大小超过 2 MiB');
      applySnapshot(next, '已编辑快照', false);
      refresh();
      const count = keys.reduce((n, key) => n + (Array.isArray(snapshot[key]) ? snapshot[key].length : 0), 0);
      if (panel.querySelector('small')) panel.querySelector('small').remove();
      if (count) panel.firstElementChild.append(el('small', `${count} 条`));
    } catch (error) {
      notice(error.message, true);
    }
  });
  if (['resources', 'principals', 'grants', 'expressions'].includes(keys[0])) {
    panel.append(quickForm(keys[0], collections, apply));
  }
  panel.append(labelNode, collections, apply);
  return panel;
}

const commonFields = {
  resources: [
    ['id', '对象 ID'], ['name', '名称'],
    ['type', '类型', ['database', 'table', 'catalog', 'view', 'tableLink', 'databaseLink', 'catalogLink', 'udf', 'location', 'lfTag', 'lfTagExpression', 'rlsPolicy']],
    ['account', '账号'], ['region', '区域'], ['parentId', '父对象 ID', null, false],
  ],
  principals: [['id', '主体 ID'], ['name', '显示名称'], ['account', '账号'],
    ['type', '类型', ['iamRole', 'iamUser', 'iamSession', 'identityCenter', 'quick', 'saml', 'udf', 'group', 'account', 'organization', 'ou']]],
  grants: [['id', 'Grant ID'], ['principalId', '受让主体 ID'], ['resourceId', '对象 ID'],
    ['permissions', '权限（逗号分隔）'], ['include', '列（逗号分隔）', null, false]],
  expressions: [['id', '表达式 ID'], ['account', '账号'], ['region', '区域'], ['tag', '标签键'], ['values', '匹配值（逗号分隔）']],
};

function quickForm(collection, editor, apply) {
  const form = el('form');
  form.className = 'quick-fields';
  for (const [key, text, values, required = true] of commonFields[collection]) {
    const control = el(values ? 'select' : 'input');
    control.name = key;
    control.required = required;
    if (values) options(control, values.map(value => [value, typeNames[value] ?? value]));
    form.append(el('label', text, control));
  }
  form.append(el('button', '添加记录'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (new Blob([editor.value]).size > maxSnapshotBytes()) throw new Error('分组大小超过 2 MiB');
      const patch = JSON.parse(editor.value);
      const fields = Object.fromEntries([...new FormData(form)]
        .map(([key, value]) => [key, value.trim()]).filter(([, value]) => value));
      let record = fields;
      if (collection === 'grants') {
        record = {
          id: fields.id, principalId: fields.principalId,
          selector: { type: 'named', resourceId: fields.resourceId },
          permissions: split(fields.permissions ?? '').map(value => value.toUpperCase()),
          ...(fields.include ? { columns: { include: split(fields.include) } } : {}),
        };
      } else if (collection === 'expressions') {
        record = { id: fields.id, account: fields.account, region: fields.region, expression: { [fields.tag]: split(fields.values ?? '') } };
      }
      patch[collection] = [...(patch[collection] ?? []), record];
      editor.value = JSON.stringify(patch, null, 2);
      apply.click();
    } catch (error) {
      notice(error.message, true);
    }
  });
  return el('details', el('summary', '新建记录'), form);
}

function refreshTargets() {
  const region = $('region').value;
  const op = $('operation').value;
  $('target-field').hidden = !op;
  $('request-details').hidden = !op;
  options($('target'), [
    ['', '按操作参数指定'],
    ...snapshot.resources.filter(item => !region || item.region === region)
      .map(item => [item.id, `${item.name}（${typeNames[item.type]} · ${item.account}）`]),
  ]);
}

function applySnapshot(next, label, rebuild = true, initialQuery) {
  const query = initialQuery ?? readQuery();
  const principals = next.principals.map(item => [item.id, `${item.name ?? item.id} · ${item.account}`]);
  const regions = [...new Set(next.resources.map(item => item.region))].sort();
  const principalId = principals.some(([id]) => id === query.principalId) ? query.principalId : principals[0]?.[0];
  const region = regions.includes(query.region) ? query.region : undefined;
  const clearEvidence = !initialQuery && (rebuild || principalId !== query.principalId || region !== query.region);
  const updatedQuery = { ...query, principalId, region };
  if (query.operation) {
    updatedQuery.operation = { ...query.operation };
    if (clearEvidence) delete updatedQuery.operation.evidence;
    if (!initialQuery && $('target').value && !next.resources.some(item =>
      item.id === $('target').value && (!region || item.region === region))) {
      delete updatedQuery.operation.targetId;
    }
    if (!initialQuery && $('execution-principal').value && !principals.some(([id]) => id === $('execution-principal').value)) {
      delete updatedQuery.operation.executionPrincipalId;
    }
  }
  const nextResult = principalId ? simulate(next, updatedQuery) : undefined;
  snapshot = next;
  $('snapshot-label').textContent = label;
  if (clearEvidence) clearRequestEvidence();
  if (rebuild) {
    $('editors').replaceChildren(...groups.map(([name, keys], index) => snapshotEditor(name, keys, index)));
  }
  options($('principal'), principals, principalId);
  options($('execution-principal'), [['', '按操作判断'], ...principals]);
  options($('region'), [['', '全部区域'], ...regions.map(region => [region, region])], region ?? '');
  refreshTargets();
  showResult(nextResult);
  importVersion++;
}

function clearRequestEvidence() {
  try {
    const value = JSON.parse($('request-json').value);
    if (value?.operation?.evidence) {
      delete value.operation.evidence;
      $('request-json').value = JSON.stringify(value, null, 2);
    }
  } catch {
    // Keep an incomplete edit available so the user can finish typing.
  }
}

function readQuery() {
  const query = { principalId: $('principal').value, region: $('region').value || undefined };
  const type = $('operation').value;
  if (!type) return query;
  const text = $('request-json').value;
  if (text.length > 65536) throw new Error('请求 JSON 超过 65,536 字符');
  const value = JSON.parse(text);
  const object = entry => entry && typeof entry === 'object' && !Array.isArray(entry);
  if (!object(value) || value.operation !== undefined && !object(value.operation)
      || value.context !== undefined && !object(value.context)) throw new Error('operation 与 context 必须为 JSON 对象');
  const requestedType = type === 'custom' ? value.operation?.type : type;
  if (typeof requestedType !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,79}$/.test(requestedType)) {
    throw new Error('请在请求 JSON 的 operation.type 填写 API 名称');
  }
  query.context = value.context ?? {};
  query.operation = { ...value.operation, type: requestedType };
  for (const [key, field] of [['targetId', 'target'], ['executionPrincipalId', 'execution-principal'], ['path', 'request-path']]) {
    if ($(field).value) query.operation[key] = $(field).value.trim();
  }
  if ($('query-columns').value.trim()) query.operation.columns = split($('query-columns').value);
  return query;
}

function run() {
  try {
    showResult(snapshot.principals.length ? simulate(snapshot, readQuery()) : undefined);
  } catch (error) {
    notice(error.message, true);
  }
}

function showResult(nextResult) {
  result = nextResult;
  const principal = snapshot.principals.find(item => item.id === result?.query.principalId);
  notice(principal ? `已模拟 ${principal.name ?? principal.id}。` : '在 Principals 分组添加主体后即可模拟。');
  const permissions = new Set(result?.resources.flatMap(item => Object.keys(item.permissions)) ?? []);
  options($('permission-filter'), [['', '全部权限'], ...[...permissions].sort().map(name => [name, name])]);
  drawResults();
}

function badge(status) {
  const span = el('span', statusNames[status] ?? '不确定');
  span.className = 'badge ' + (Object.hasOwn(statusNames, status) ? status : 'unknown');
  return span;
}

function details(label, ...content) {
  return el('details', el('summary', label), ...content);
}

function evidence(items) {
  if (!Array.isArray(items) || !items.length) return undefined;
  const list = el('ul');
  list.className = 'evidence';
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      list.append(el('li', String(item)));
      continue;
    }
    const id = typeof item.id === 'string' ? item.id : '';
    const message = typeof item.message === 'string' ? item.message : id;
    const row = el('li', message, el('br'), el('small',
      recordIds([id, ...(Array.isArray(item.records) ? item.records : [])]).join(' · ')));
    for (const source of item.sources ?? []) {
      if (source.quote) row.append(el('blockquote', source.quote));
      if (source.translation) row.append(el('p', source.translation));
      const url = source.url ?? source;
      try {
        const link = new URL(url);
        if (link.protocol !== 'https:') continue;
        const anchor = el('a', source.title ?? link.hostname + link.pathname);
        anchor.href = link.href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        row.append(el('br'), anchor);
      } catch {
        // Sources are optional when the conclusion comes from a snapshot.
      }
    }
    list.append(row);
  }
  return list;
}

function section(label, ...items) {
  const block = el('section', el('h4', label), ...items);
  block.className = 'result-section';
  return block;
}

function table(headers, rows) {
  const heading = el('tr', ...headers.map(label => {
    const th = el('th', label);
    th.scope = 'col';
    return th;
  }));
  const body = el('tbody', ...rows.map(row => el('tr', ...row.map(cell => el('td', cell)))));
  const scroll = el('div', el('table', el('thead', heading), body));
  scroll.className = 'table-scroll';
  return scroll;
}

function rowScope(rows, resourceId) {
  if (!rows) return undefined;
  const columns = Object.entries(rows.columns ?? {});
  const shown = columns.map(([name, value]) => [
    el('code', name),
    badge(value.status),
    value.predicate === undefined ? '—' : el('code', String(value.predicate)),
    details('依据', evidence(value.evidence)),
  ]);
  const samples = (rows.samples ?? []).map(sample => [
    String(sample.index + 1),
    ...columns.map(([name]) => {
      const value = sample.cells[name];
      const input = snapshot.samples?.[resourceId]?.[sample.index] ?? {};
      return el('div', badge(value?.status), el('div', el('code', Object.hasOwn(input, name) ? JSON.stringify(input[name]) : '未采集')),
        value?.evidence?.length ? details('依据', evidence(value.evidence)) : undefined);
    }),
  ]);
  return section('列与行条件', shown.length ? table(['列', 'SELECT', '有效行条件', '证据'], shown) : el('p', '无列信息'),
    evidence(rows.evidence),
    samples.length ? details('合成行预览', table(['样本', ...columns.map(([name]) => name)], samples)) : undefined);
}

function tagScope(item) {
  const assignments = [
    ...Object.entries(item.lfTags ?? {}).map(([key, assignment]) => ['资源', key, assignment]),
    ...Object.entries(item.columnLfTags ?? {}).flatMap(([column, tags]) =>
      Object.entries(tags).map(([key, assignment]) => [column, key, assignment])),
  ];
  if (!assignments.length) return undefined;
  return details('有效 LF-Tags', table(['作用范围', '标签键', '有效值', '赋值来源'],
    assignments.map(([scope, key, { values, resourceId, column }]) =>
      [scope, key, values.join('、'), el('code', column ? resourceId + '#' + column : resourceId)])));
}

function grantScopes(scopes) {
  return (scopes ?? []).map(scope => {
    const recipient = scope.recipientScope;
    const recipientLabel = recipient.type === 'sameAccount'
      ? `受让人限账号 ${recipient.account}` : `受让人可在账号 ${recipient.account} 内或符合条件的外部账号`;
    const label = el('summary', recipientLabel, ' ', badge(scope.status));
    return el('details', label,
      scope.columns?.length ? el('p', '列 ', scope.columns.join('、')) : undefined,
      scope.predicates?.length ? el('p', '行条件 ', scope.predicates.join(' AND ')) : undefined,
      ...scope.iamPrerequisites.map(check => el('p', check.action, check.when === 'externalRam' ? '（经 RAM 对外共享） ' : ' ', badge(check.status))),
      evidence(scope.evidence));
  });
}

function renderResource(item, filteredPermissions) {
  const resource = item.resource;
  const granted = Object.values(item.permissions).filter(permission => permission.status === 'allow').length;
  const label = el('summary', resource.name ?? resource.id, el('small', typeNames[resource.type] ?? resource.type),
    granted ? el('small', `${granted} 项已授予`) : undefined);
  const result = el('details', label);
  result.className = 'resource';
  function expand() {
    if (!result.open) return;
    result.removeEventListener('toggle', expand);
    const permissions = filteredPermissions.map(([name, permission]) => {
      const summary = el('summary', name, ' ', badge(permission.status));
      const option = permission.grantable;
      return el('details', summary, evidence(permission.evidence),
        option ? el('p', '可转授 ', badge(option.status)) : undefined,
        evidence(option?.evidence),
        option?.columns?.length ? el('p', '可转授列 ', option.columns.join('、')) : undefined,
        ...grantScopes(option?.scopes));
    });
    const metadata = item.metadata ?? {};
    const metadataBlock = section('元数据',
      el('p', '可见性 ', badge(metadata.status)),
      metadata.columns?.length ? el('p', '可见列 ', metadata.columns.map(column => column.name ?? column).join('、')) : undefined,
      Object.keys(metadata.parameters ?? {}).length ? details('返回属性', el('pre', JSON.stringify(metadata.parameters, null, 2))) : undefined,
      item.hybrid ? el('p', `元数据路径 ${item.hybrid.metadata} · 存储路径 ${item.hybrid.storage}`) : undefined,
      evidence(metadata.evidence), evidence(item.hybrid?.evidence), tagScope(item));
    const empty = el('div', el('p', '其它适用授权 ', badge(item.missing?.status)), evidence(item.missing?.evidence));
    result.append(el('div',
      section('Lake Formation 权限', permissions.length ? el('div', ...permissions) : empty, evidence(item.evidence)),
      metadataBlock, rowScope(item.rows, resource.id)));
  }
  result.addEventListener('toggle', expand);
  return result;
}

function drawOperation() {
  const target = $('operation-result');
  target.replaceChildren();
  const operation = result?.operation;
  if (!operation) return;
  const title = operations.find(([key]) => key === result.query.operation.type)?.[1] ?? result.query.operation.type;
  target.append(el('h3', title, badge(operation.status)));
  const stepLabels = {
    source: '源表与引用列', sourceMetadata: 'Glue 源表元数据', sourceStorage: '源数据存储',
    getDataAccess: 'LF 取数权限', queryPlanning: '细粒度查询规划', startQuery: '提交 Athena 查询',
    defaultDatabase: '默认库可见性', resultConfiguration: '查询结果配置',
    registrationStorage: '注册角色的存储权限', resultRead: '读取查询结果', finalAccess: '最终文件访问',
    engineLink: '资源链接', externalCatalog: '外部 Athena Catalog',
  };
  for (const step of operation.steps ?? []) {
    target.append(el('details', el('summary', step.label ?? stepLabels[step.id] ?? step.id, ' ', badge(step.status)), evidence(step.evidence)));
  }
  if (!operation.steps?.length) target.append(evidence(operation.evidence) ?? '');
  const extras = Object.fromEntries(Object.entries(operation).filter(([key]) => !['steps', 'status', 'evidence'].includes(key)));
  if (Object.keys(extras).length) target.append(details('操作返回内容', el('pre', JSON.stringify(extras, null, 2))));
}

function drawResults() {
  $('export-results').disabled = !result;
  $('copy-reasons').disabled = !result;
  drawOperation();
  const search = $('resource-filter').value.trim().toLowerCase();
  const action = $('permission-filter').value;
  const filter = $('status-filter').value;
  const target = $('resource-results');
  target.replaceChildren();
  const byId = new Map(snapshot.resources.map(item => [item.id, item]));
  const tree = new Map();
  let count = 0;
  for (const item of result?.resources ?? []) {
    const resource = item.resource;
    const parents = [];
    let ancestor = byId.get(resource.parentId);
    while (ancestor) {
      parents.unshift(ancestor);
      ancestor = byId.get(ancestor.parentId);
    }
    const path = [[resource.account, resource.account ?? '账号未知'], [resource.region, resource.region ?? '区域未知'],
      ...parents.map(parent => [parent.id, parent.name ?? parent.id])];
    if (search && ![...path.map(([, label]) => label), resource.name, resource.id].join(' ').toLowerCase().includes(search)) continue;
    const permissions = Object.entries(item.permissions).filter(([name, permission]) =>
      (!action || name === action) && (!filter || permission.status === filter));
    if (action && !permissions.length) continue;
    if (filter && !permissions.length && item.metadata?.status !== filter) continue;
    let groups = tree;
    let container = target;
    for (const [id, name] of path) {
      if (!groups.has(id)) {
        const panel = details(name);
        panel.className = 'tree';
        panel.open = true;
        container.append(panel);
        groups.set(id, { panel, children: new Map() });
      }
      const node = groups.get(id);
      container = node.panel;
      groups = node.children;
    }
    container.append(renderResource(item, permissions));
    count++;
  }
  $('resource-count').textContent = `${count} 个资源`;
  if (!count) target.append(el('p', result ? '当前筛选无匹配资源。' : '运行模拟后在此查看权限与证据。'));
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
  const anchor = el('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('request').addEventListener('submit', event => {
  event.preventDefault();
  run();
});
$('operation').addEventListener('change', () => {
  $('request-json').value = JSON.stringify({ operation: $('operation').value === 'custom' ? { type: '' } : {}, context: {} }, null, 2);
  refreshTargets();
  if ($('operation').value === 'custom') $('request-details').open = true;
});
$('region').addEventListener('change', refreshTargets);
for (const key of ['principal', 'region', 'target', 'execution-principal', 'query-columns', 'request-path']) {
  $(key).addEventListener('change', clearRequestEvidence);
}
for (const key of ['resource-filter', 'status-filter', 'permission-filter']) $(key).addEventListener('input', drawResults);
$('export-snapshot').addEventListener('click', () => download('lake-formation-snapshot.json', snapshot));
$('export-results').addEventListener('click', () => { if (result) download('lake-formation-result.json', result); });
$('copy-reasons').addEventListener('click', async () => {
  if (!result) return;
  const lines = [];
  const seen = new Set();
  const visited = new WeakSet();
  function collect(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (typeof value.id === 'string' && typeof value.message === 'string' && value.rule) {
      const ids = recordIds(Array.isArray(value.records) ? value.records : []);
      const line = `${value.id} ${value.message} ${ids.join(', ')}`.trim();
      if (!seen.has(line)) lines.push(line);
      seen.add(line);
      return;
    }
    Object.values(value).forEach(collect);
  }
  collect(result);
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    notice('已复制计算原因。');
  } catch {
    notice('浏览器未允许复制，可导出结果查看所有证据。', true);
  }
});
$('import-file').addEventListener('click', () => $('snapshot-file').click());
$('snapshot-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const version = ++importVersion;
  try {
    if (file.size > maxSnapshotBytes()) throw new Error('快照大小超过 2 MiB');
    const next = parseSnapshot(await file.text());
    if (version === importVersion) applySnapshot(next, file.name);
  } catch (error) {
    if (version === importVersion) notice(error.message, true);
  }
});
$('edit-json').addEventListener('click', () => {
  $('snapshot-json').value = JSON.stringify(snapshot, null, 2);
  $('json-error').textContent = '';
  $('json-dialog').showModal();
  $('snapshot-json').focus();
});
$('close-json').addEventListener('click', () => $('json-dialog').close());
$('json-form').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const next = parseSnapshot($('snapshot-json').value);
    applySnapshot(next, '已编辑快照');
    $('json-dialog').close();
  } catch (error) {
    $('json-error').textContent = error.message;
  }
});
options($('operation'), operations);
$('operation').value = demoQuery.operation.type;
$('query-columns').value = demoQuery.operation.columns.join(', ');
const { type, targetId, columns, ...advanced } = demoQuery.operation;
$('request-json').value = JSON.stringify({ operation: advanced, context: {} }, null, 2);
applySnapshot(snapshot, '合成示例', true, demoQuery);
$('target').value = targetId;
