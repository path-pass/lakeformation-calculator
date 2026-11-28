import { demoQuery, demoSnapshot } from './demo.mjs';
import { maxSnapshotBytes } from './snapshot.mjs';
import { createBrowserWork } from './browser-work.mjs';
import { recordIds } from './evidence.mjs';
import { DiagnosticError, isDiagnostic, msg, parseJson } from './diagnostics.mjs';
import { chooseLanguage, formatMessage, languages, messages } from './i18n.mjs';

const $ = id => document.getElementById(id);
const statuses = new Set(['allow', 'deny', 'unknown', 'notApplicable']);
const operations = [
  '', 'GetDatabase', 'GetDatabases', 'GetTable', 'GetTables', 'SearchTables',
  'CreateDatabase', 'CreateTable', 'UpdateDatabase', 'UpdateTable', 'DeleteDatabase', 'DeleteTable',
  'AthenaSelect', 'GlueSparkSelect', 'S3GetObject', 'GetTemporaryDataLocationCredentials', 'EmrS3GetObject',
  'CatalogEntry', 'EmrExecuteUdf', 'GrantPermissions', 'CreateLFTagExpression', 'UpdateLFTagExpression',
  'CreateRLSPolicy', 'UpdateRLSPolicy', 'AttachRLSPolicy', 'DetachRLSPolicy',
  'ListRLSPolicies', 'ListRLSPolicyAttachments', 'custom',
];
const groups = [
  ['ui.group.catalog', ['resources', 'samples']],
  ['ui.group.principals', ['principals', 'accounts']],
  ['ui.group.tags', ['expressions', 'lfTags']],
  ['ui.group.grants', ['grants', 'filters', 'rlsPolicies', 'rlsAttachments']],
  ['ui.group.sharing', ['shares', 'optIns', 'locations', 'iam', 'completeness']],
];
const languageKey = 'lf-sim-language';
const textMessages = new WeakMap();
const requestWork = createBrowserWork();
let locale = chooseLanguage(navigator.languages?.length ? navigator.languages : [navigator.language], storedLanguage());
let snapshot = structuredClone(demoSnapshot);
let result;
let resultDownload;
let activeWork;

function storedLanguage() {
  try {
    return localStorage.getItem(languageKey);
  } catch {
    return undefined;
  }
}

function translate(diagnostic) {
  return formatMessage(locale, diagnostic);
}

function applyLanguage(next, remember = false) {
  locale = next;
  document.documentElement.lang = locale;
  $('language').value = locale;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = translate(msg(node.dataset.i18n));
  for (const [field, attribute] of [['i18nPlaceholder', 'placeholder'], ['i18nAriaLabel', 'aria-label']]) {
    for (const node of document.querySelectorAll(`[data-i18n-${attribute}]`)) {
      node.setAttribute(attribute, translate(msg(node.dataset[field])));
    }
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const diagnostic = textMessages.get(node);
    if (diagnostic) node.data = translate(diagnostic);
  }
  if (remember) {
    try {
      localStorage.setItem(languageKey, locale);
    } catch {
      // The current page still works when storage is unavailable.
    }
  }
}

function rendered(child) {
  if (!isDiagnostic(child)) return child;
  const node = document.createTextNode(translate(child));
  textMessages.set(node, child);
  return node;
}

function el(tag, ...children) {
  const node = document.createElement(tag);
  node.append(...children.filter(child => child !== undefined && child !== null).map(rendered));
  return node;
}

function setText(node, value) {
  node.replaceChildren();
  for (const [index, part] of (Array.isArray(value) ? value : [value]).entries()) {
    if (index) node.append('\n');
    node.append(rendered(part));
  }
}

function options(select, pairs, preferred = select.value) {
  select.replaceChildren(...pairs.map(([value, label, language]) => {
    const option = el('option', label);
    option.value = value;
    if (language) option.lang = language;
    return option;
  }));
  if (pairs.some(([value]) => value === preferred)) select.value = preferred;
}

function notice(message, error = false) {
  setText($('status'), message);
  $('status').classList.toggle('error', error);
}

async function withWork(task, onError = error => notice(diagnosticsFor(error), true)) {
  activeWork?.abort();
  const controller = new AbortController();
  activeWork = controller;
  try {
    await task(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) onError(error);
  } finally {
    if (activeWork === controller) activeWork = undefined;
  }
}

function diagnosticsFor(error) {
  return error instanceof DiagnosticError ? error.issues : msg('ui.error.unexpected');
}

function messageCount(count, singular, plural) {
  return msg(count === 1 ? singular : plural, { count });
}

function resourceTypeLabel(type) {
  const code = 'ui.type.' + type;
  return Object.hasOwn(messages.en, code) ? msg(code) : type;
}

function operationLabel(operation) {
  return msg('ui.ops.' + (operation || 'overview'));
}

function pathLabel(path) {
  return { lf: 'Lake Formation', iam: 'IAM' }[path] ?? msg('ui.path.unknown');
}

function stepLabel(id) {
  const separator = id.indexOf(':');
  const code = 'ui.step.' + (separator === -1 ? id : id.slice(0, separator));
  if (!Object.hasOwn(messages.en, code)) return msg('ui.step.generic', { id });
  return separator === -1 ? msg(code) : msg('ui.step.withId', { label: msg(code), id: id.slice(separator + 1) });
}

function declaredLanguage(record) {
  if (typeof record.lang !== 'string' || record.lang.length > 40) return undefined;
  try {
    return Intl.getCanonicalLocales(record.lang)[0];
  } catch {
    return undefined;
  }
}

function resourceName(record) {
  const name = record.name ?? record.id;
  const language = declaredLanguage(record);
  if (!language) return name;
  const node = el('bdi', name);
  node.lang = language;
  return node;
}

function split(text) {
  return text.split(',').map(value => value.trim()).filter(Boolean);
}

function snapshotEditor(label, keys, index) {
  const records = keys.reduce((count, key) => count + (Array.isArray(snapshot[key]) ? snapshot[key].length : 0), 0);
  const status = records ? el('small', messageCount(records, 'ui.recordCountOne', 'ui.recordsCount')) : undefined;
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
  const labelNode = el('label', msg('ui.editGroupJson'));
  labelNode.htmlFor = collections.id;
  const apply = el('button', msg('ui.applyGroup'));
  apply.type = 'button';
  function applyGroup(addition) {
    return withWork(async signal => {
      const text = collections.value;
      if (new Blob([text]).size > maxSnapshotBytes()) throw new DiagnosticError(msg('ui.error.groupSize'));
      const next = await requestWork('group', { snapshot, keys, text, addition }, signal);
      if (!await applySnapshot(next, msg('ui.editedSnapshot'), signal, { rebuild: false, canApply: () => collections.value === text })) return;
      refresh();
      const count = keys.reduce((n, key) => n + (Array.isArray(snapshot[key]) ? snapshot[key].length : 0), 0);
      panel.querySelector('small')?.remove();
      if (count) panel.firstElementChild.append(el('small', messageCount(count, 'ui.recordCountOne', 'ui.recordsCount')));
    });
  }
  apply.addEventListener('click', () => applyGroup());
  if (['resources', 'principals', 'grants', 'expressions'].includes(keys[0])) {
    panel.append(quickForm(keys[0], applyGroup));
  }
  panel.append(labelNode, collections, apply);
  return panel;
}

const commonFields = {
  resources: [
    ['id', msg('ui.resourceId')], ['name', msg('ui.fieldName')],
    ['type', msg('ui.fieldType'), ['database', 'table', 'catalog', 'view', 'tableLink', 'databaseLink', 'catalogLink', 'udf', 'location', 'lfTag', 'lfTagExpression', 'rlsPolicy']],
    ['account', msg('ui.account')], ['region', msg('ui.region')], ['parentId', msg('ui.parentId'), null, false],
  ],
  principals: [['id', msg('ui.principalId')], ['name', msg('ui.displayName')], ['account', msg('ui.account')],
    ['type', msg('ui.fieldType'), ['iamRole', 'iamUser', 'iamSession', 'identityCenter', 'quick', 'saml', 'udf', 'group', 'account', 'organization', 'ou']]],
  grants: [['id', msg('ui.grantId')], ['principalId', msg('ui.recipientId')], ['resourceId', msg('ui.resourceId')],
    ['permissions', msg('ui.permissionsList')], ['include', msg('ui.columnsList'), null, false]],
  expressions: [['id', msg('ui.expressionId')], ['account', msg('ui.account')], ['region', msg('ui.region')], ['tag', msg('ui.tagKey')], ['values', msg('ui.tagValuesList')]],
};

function quickForm(collection, applyGroup) {
  const form = el('form');
  form.noValidate = true;
  form.className = 'quick-fields';
  for (const [key, text, values, required = true] of commonFields[collection]) {
    const control = el(values ? 'select' : 'input');
    control.name = key;
    control.required = required;
    if (values) options(control, values.map(value => [value, resourceTypeLabel(value)]));
    form.append(el('label', text, control));
  }
  form.append(el('button', msg('ui.addRecord')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      const fields = Object.fromEntries([...new FormData(form)]
        .map(([key, value]) => [key, value.trim()]).filter(([, value]) => value));
      const missing = commonFields[collection].find(([key, , , required = true]) => required && !fields[key]);
      if (missing) {
        form.elements.namedItem(missing[0]).focus();
        throw new DiagnosticError(msg('ui.error.requiredField', { field: missing[1] }));
      }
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
      applyGroup({ collection, record });
    } catch (error) {
      activeWork?.abort();
      notice(diagnosticsFor(error), true);
    }
  });
  return el('details', el('summary', msg('ui.newRecord')), form);
}

function refreshTargets() {
  const region = $('region').value;
  const op = $('operation').value;
  $('target-field').hidden = !op;
  $('request-details').hidden = !op;
  options($('target'), [
    ['', msg('ui.targetInParameters')],
    ...snapshot.resources.filter(item => !region || item.region === region)
      .map(item => {
        const language = declaredLanguage(item);
        const label = language ? `${item.name} · ${item.account}` :
          msg('ui.resourceOption', { name: item.name, type: resourceTypeLabel(item.type), account: item.account });
        return [item.id, label, language];
      }),
  ]);
}

async function applySnapshot(next, label, signal, { rebuild = true, initialQuery, canApply = () => true } = {}) {
  if (signal.aborted || !canApply()) return false;
  const query = initialQuery ?? readQuery();
  const principals = next.principals.map(item => [item.id, `${item.name ?? item.id} · ${item.account}`, declaredLanguage(item)]);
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
  function commitSnapshot() {
    snapshot = next;
    setText($('snapshot-label'), label);
    if (clearEvidence) clearRequestEvidence();
    if (rebuild) {
      $('editors').replaceChildren(...groups.map(([name, keys], index) => snapshotEditor(msg(name), keys, index)));
    }
    options($('principal'), principals, principalId);
    options($('execution-principal'), [['', msg('ui.roleInParameters')], ...principals]);
    options($('region'), [['', msg('ui.allRegions')], ...regions.map(region => [region, region])], region ?? '');
    refreshTargets();
    if (initialQuery) $('target').value = initialQuery.operation?.targetId ?? '';
  }
  if (initialQuery) commitSnapshot();
  const nextResult = principalId ? await requestWork('simulate', { snapshot: next, query: updatedQuery }, signal) : undefined;
  if (signal.aborted || !canApply()) return false;
  if (!initialQuery) commitSnapshot();
  showResult(nextResult);
  return true;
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
  if (text.length > 65536) throw new DiagnosticError(msg('ui.error.requestSize'));
  const value = parseJson(text);
  const object = entry => entry && typeof entry === 'object' && !Array.isArray(entry);
  if (!object(value) || value.operation !== undefined && !object(value.operation)
      || value.context !== undefined && !object(value.context)) throw new DiagnosticError(msg('ui.error.requestShape'));
  const requestedType = type === 'custom' ? value.operation?.type : type;
  if (typeof requestedType !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,79}$/.test(requestedType)) {
    throw new DiagnosticError(msg('ui.error.apiName'));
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
  return withWork(async signal => {
    const next = snapshot.principals.length
      ? await requestWork('simulate', { snapshot, query: readQuery() }, signal) : undefined;
    if (!signal.aborted) showResult(next);
  });
}

function showResult(next) {
  result = next?.result;
  resultDownload = next?.download;
  const principal = snapshot.principals.find(item => item.id === result?.query.principalId);
  notice(principal ? el('span', msg('ui.simulated'), ' ', resourceName(principal)) : msg('ui.noPrincipal'));
  const permissions = new Set(result?.resources.flatMap(item => Object.keys(item.permissions)) ?? []);
  options($('permission-filter'), [['', msg('ui.allPermissions')], ...[...permissions].sort().map(name => [name, name])]);
  drawOperation();
  drawResults();
}

function badge(status) {
  const span = el('span', msg('ui.status.' + (statuses.has(status) ? status : 'unknown')));
  span.className = 'badge ' + (statuses.has(status) ? status : 'unknown');
  return span;
}

function details(label, ...content) {
  return el('details', el('summary', label), ...content);
}

function detailBudget() {
  let remaining = 300;
  return {
    truncated: false,
    take(count) {
      if (count > remaining) {
        this.truncated = true;
        return false;
      }
      remaining -= count;
      return true;
    },
    rows(items, max = 50) {
      const shown = [];
      for (const item of items) {
        if (shown.length === max || !this.take(1)) {
          this.truncated = true;
          break;
        }
        shown.push(item);
      }
      return shown;
    },
  };
}

function evidence(items, budget) {
  if (!Array.isArray(items) || !items.length) return undefined;
  const list = el('ul');
  list.className = 'evidence';
  for (const item of budget ? budget.rows(items) : items) {
    if (!item || typeof item !== 'object') {
      list.append(el('li', String(item)));
      continue;
    }
    const id = typeof item.id === 'string' ? item.id : '';
    const message = isDiagnostic(item) ? item : id;
    const records = Array.isArray(item.records) ? item.records : [];
    const ids = budget ? budget.rows(records) : records;
    const row = el('li', message, el('br'), el('small', recordIds([id, ...ids]).join(' · ')));
    const sources = item.sources ?? [];
    for (const source of budget ? budget.rows(sources) : sources) {
      if (source.quote) {
        const quote = el('blockquote', source.quote);
        quote.lang = 'en';
        row.append(quote);
      }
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

function rowScope(rows, resourceId, budget) {
  if (!rows) return undefined;
  const columns = budget.rows(entries(rows.columns), 30);
  const samples = [];
  for (const sample of budget.rows(rows.samples ?? [], 20)) {
    if (!budget.take(columns.length)) break;
    const input = snapshot.samples?.[resourceId]?.[sample.index] ?? {};
    samples.push([
      String(sample.index + 1),
      ...columns.map(([name]) => {
        const value = sample.cells[name];
        return el('div', badge(value?.status), el('div', el('code', Object.hasOwn(input, name) ? JSON.stringify(input[name]) : msg('ui.notCollected'))),
          value?.evidence?.length ? details(msg('ui.evidence'), evidence(value.evidence, budget)) : undefined);
      }),
    ]);
  }
  const shown = columns.map(([name, value]) => [
    el('code', name),
    badge(value.status),
    value.predicate === undefined ? '—' : el('code', String(value.predicate)),
    details(msg('ui.evidence'), evidence(value.evidence, budget)),
  ]);
  return section(msg('ui.cellScope'), shown.length ? table([msg('ui.column'), 'SELECT', msg('ui.rowCondition'), msg('ui.evidence')], shown) : el('p', msg('ui.noColumns')),
    evidence(rows.evidence, budget),
    samples.length ? details(msg('ui.syntheticPreview'), table([msg('ui.sample'), ...columns.map(([name]) => name)], samples)) : undefined);
}

function* entries(object) {
  for (const key in object) {
    if (Object.hasOwn(object, key)) yield [key, object[key]];
  }
}

function tagScope(item, budget) {
  function* allAssignments() {
    for (const [key, assignment] of entries(item.lfTags)) yield [msg('ui.resource'), key, assignment];
    for (const { name } of item.resource.columns ?? []) {
      const overrides = item.columnLfTags?.[name] ?? {};
      for (const [key, assignment] of entries(item.lfTags)) {
        if (!Object.hasOwn(overrides, key)) yield [name, key, assignment];
      }
      for (const [key, assignment] of entries(overrides)) yield [name, key, assignment];
    }
  }
  const assignments = budget.rows(allAssignments());
  if (!assignments.length) return undefined;
  return details(msg('ui.effectiveTags'), table([msg('ui.scope'), msg('ui.tagKey'), msg('ui.effectiveValue'), msg('ui.assignmentSource')],
    assignments.map(([scope, key, { values, resourceId, column }]) =>
      [scope, key, values.join(', '), el('code', column ? resourceId + '#' + column : resourceId)])));
}

function grantScopes(scopes, budget) {
  return budget.rows(scopes ?? []).map(scope => {
    const recipient = scope.recipientScope;
    const recipientLabel = recipient.type === 'sameAccount'
      ? msg('ui.sameAccountRecipient', { account: recipient.account }) : msg('ui.eligibleRecipient', { account: recipient.account });
    const label = el('summary', recipientLabel, ' ', badge(scope.status));
    return el('details', label,
      scope.columns?.length ? el('p', msg('ui.columnsValue', { columns: scope.columns.join(', ') })) : undefined,
      scope.predicates?.length ? el('p', msg('ui.predicatesValue', { predicates: scope.predicates.join(' AND ') })) : undefined,
      ...budget.rows(scope.iamPrerequisites).map(check => el('p', check.action, check.when === 'externalRam' ? msg('ui.externalRam') : ' ', badge(check.status))),
      evidence(scope.evidence, budget));
  });
}

function renderResource(item, filteredPermissions) {
  const resource = item.resource;
  const granted = Object.values(item.permissions).filter(permission => permission.status === 'allow').length;
  const label = el('summary', resourceName(resource), el('small', resourceTypeLabel(resource.type)),
    granted ? el('small', msg('ui.grantedCount', { count: granted })) : undefined);
  const result = el('details', label);
  result.className = 'resource';
  function expand() {
    if (!result.open) return;
    result.removeEventListener('toggle', expand);
    const budget = detailBudget();
    const tags = tagScope(item, budget);
    const permissions = budget.rows(filteredPermissions).map(([name, permission]) => {
      const summary = el('summary', name, ' ', badge(permission.status));
      const option = permission.grantable;
      return el('details', summary, evidence(permission.evidence, budget),
        option ? el('p', msg('ui.grantable'), ' ', badge(option.status)) : undefined,
        evidence(option?.evidence, budget),
        option?.columns?.length ? el('p', msg('ui.grantableColumns', { columns: option.columns.join(', ') })) : undefined,
        ...grantScopes(option?.scopes, budget));
    });
    const metadata = item.metadata ?? {};
    const metadataBlock = section(msg('ui.metadata'),
      el('p', msg('ui.visibility'), ' ', badge(metadata.status)),
      metadata.columns?.length ? el('p', msg('ui.visibleColumns', { columns: metadata.columns.map(column => column.name ?? column).join(', ') })) : undefined,
      Object.keys(metadata.parameters ?? {}).length ? details(msg('ui.properties'), el('pre', JSON.stringify(metadata.parameters, null, 2))) : undefined,
      item.hybrid ? el('p', msg('ui.hybridPaths', { metadata: pathLabel(item.hybrid.metadata), storage: pathLabel(item.hybrid.storage) })) : undefined,
      evidence(metadata.evidence, budget), evidence(item.hybrid?.evidence, budget), tags);
    const permissionsBlock = section(msg('ui.lfPermissions'),
      permissions.length ? el('div', ...permissions) : el('div', el('p', msg('ui.otherGrants'), ' ', badge(item.missing?.status)), evidence(item.missing?.evidence, budget)),
      evidence(item.evidence, budget));
    const rows = rowScope(item.rows, resource.id, budget);
    result.append(el('div',
      budget.truncated ? el('p', msg('ui.detailTruncated')) : undefined,
      permissionsBlock, metadataBlock, rows));
  }
  result.addEventListener('toggle', expand);
  return result;
}

function drawOperation() {
  const target = $('operation-result');
  target.replaceChildren();
  const operation = result?.operation;
  if (!operation) return;
  const type = result.query.operation.type;
  const title = operations.includes(type) ? operationLabel(type) : type;
  const budget = detailBudget();
  target.append(el('h3', title, badge(operation.status)));
  for (const step of budget.rows(operation.steps ?? [])) {
    target.append(decisionDetails(step.id, step, budget));
  }
  for (const key of ['resultRead', 'vending', 'viewRange', 'metadata']) {
    if (operation[key]?.status && budget.take(1)) target.append(decisionDetails(key, operation[key], budget));
  }
  if (!operation.steps?.length) target.append(evidence(operation.evidence, budget) ?? '');
  const extras = Object.entries(operation).filter(([key]) => !['steps', 'status', 'evidence'].includes(key));
  if (extras.length && budget.take(1)) {
    const preview = operationPreview(Object.fromEntries(extras), budget);
    target.append(details(msg('ui.operationDetails'), el('pre', JSON.stringify(preview, null, 2))));
  }
  if (budget.truncated) target.append(el('p', msg('ui.detailTruncated')));
}

function operationPreview(value, budget) {
  if (typeof value === 'string' && value.length > 1024) {
    budget.truncated = true;
    return value.slice(0, 1024);
  }
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return budget.rows(value).map(item => operationPreview(item, budget));
  return Object.fromEntries(budget.rows(entries(value)).map(([key, item]) => [key, operationPreview(item, budget)]));
}

function decisionDetails(id, decision, budget) {
  return el('details', el('summary', stepLabel(id), ' ', badge(decision.status)),
    decision.steps?.length ? el('div', ...budget.rows(decision.steps).map(step => decisionDetails(step.id, step, budget))) : evidence(decision.evidence, budget));
}

function drawResults() {
  $('export-results').disabled = !resultDownload;
  $('copy-reasons').disabled = !result;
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
    const path = [[resource.account, resource.account ?? msg('ui.unknownAccount')], [resource.region, resource.region ?? msg('ui.unknownRegion')],
      ...parents.map(parent => [parent.id, parent.name ?? parent.id])];
    if (search && ![...path.map(([, label]) => isDiagnostic(label) ? translate(label) : label), resource.name, resource.id].join(' ').toLowerCase().includes(search)) continue;
    const permissions = Object.entries(item.permissions).filter(([name, permission]) =>
      (!action || name === action) && (!filter || permission.status === filter));
    if (action && !permissions.length) continue;
    if (filter && !permissions.length && item.metadata?.status !== filter) continue;
    let groups = tree;
    let container = target;
    for (const [id, name] of path) {
      if (!groups.has(id)) {
        const panel = details(byId.has(id) ? resourceName(byId.get(id)) : name);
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
  setText($('resource-count'), messageCount(count, 'ui.resourceCountOne', 'ui.resourceCount'));
  if (!count) target.append(el('p', result ? msg('ui.noMatchingResources') : msg('ui.runToSeeResults')));
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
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
$('request').addEventListener('input', () => activeWork?.abort());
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
$('export-snapshot').addEventListener('click', () => download('lake-formation-snapshot.json',
  new Blob([JSON.stringify(snapshot, null, 2) + '\n'], { type: 'application/json' })));
$('export-results').addEventListener('click', () => { if (resultDownload) download('lake-formation-result.json', resultDownload); });
$('copy-reasons').addEventListener('click', async () => {
  if (!result) return;
  const lines = [];
  const seen = new Set();
  const visited = new WeakSet();
  function collect(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (typeof value.id === 'string' && isDiagnostic(value) && value.rule) {
      const ids = recordIds(Array.isArray(value.records) ? value.records : []);
      const line = `${value.id} ${translate(value)} ${ids.join(', ')}`.trim();
      if (!seen.has(line)) lines.push(line);
      seen.add(line);
      return;
    }
    Object.values(value).forEach(collect);
  }
  collect(result);
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    notice(msg('ui.copied'));
  } catch {
    notice(msg('ui.copyDenied'), true);
  }
});
$('import-file').addEventListener('click', () => $('snapshot-file').click());
$('snapshot-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  withWork(async signal => {
    if (file.size > maxSnapshotBytes()) throw new DiagnosticError(msg('input.snapshotSize'));
    const next = await requestWork('parse', { file }, signal);
    await applySnapshot(next, file.name, signal);
  });
});
$('edit-json').addEventListener('click', () => {
  $('snapshot-json').value = JSON.stringify(snapshot, null, 2);
  $('json-error').textContent = '';
  $('json-dialog').showModal();
  $('snapshot-json').focus();
});
$('close-json').addEventListener('click', () => $('json-dialog').close());
let editorWork;
function stopEditorWork() {
  if (!$('json-dialog').open) editorWork?.abort();
}
$('json-dialog').addEventListener('close', stopEditorWork);
$('snapshot-json').addEventListener('input', () => editorWork?.abort());
$('json-form').addEventListener('submit', event => {
  event.preventDefault();
  $('json-error').textContent = '';
  const canApply = () => $('json-dialog').open;
  withWork(async signal => {
    const text = $('snapshot-json').value;
    if (new Blob([text]).size > maxSnapshotBytes()) throw new DiagnosticError(msg('input.snapshotSize'));
    const next = await requestWork('parse', { text }, signal);
    if (await applySnapshot(next, msg('ui.editedSnapshot'), signal, { canApply })) $('json-dialog').close();
  }, error => { if (canApply()) setText($('json-error'), diagnosticsFor(error)); });
  editorWork = activeWork;
});
options($('language'), languages.map(({ code, label }) => [code, label, code]), locale);
$('language').addEventListener('change', () => applyLanguage($('language').value, true));
applyLanguage(locale);
options($('operation'), operations.map(operation => [operation, operationLabel(operation)]));
$('operation').value = demoQuery.operation.type;
$('query-columns').value = demoQuery.operation.columns.join(', ');
const { type, targetId, columns, ...advanced } = demoQuery.operation;
$('request-json').value = JSON.stringify({ operation: advanced, context: {} }, null, 2);
withWork(signal => applySnapshot(snapshot, msg('ui.demoSnapshot'), signal, { initialQuery: demoQuery }));
