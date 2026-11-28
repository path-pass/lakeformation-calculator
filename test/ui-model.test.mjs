import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { messages } from '../site/i18n.mjs';
import { tableView } from '../src/model/table-view.js';
import { overview } from '../src/model/overview.js';
import { operationView, headlineCode } from '../src/model/operation-view.js';
import {
  buildRequest, clearMissing, defaultQuestion, operationGroups, operationSpec, questionProblems, resultKey, sourceActor,
} from '../src/model/question.js';
import { applyFix, draftIssues, draftRecords, emptyDraft, permissionsByType } from '../src/model/grant-form.js';

const clone = () => structuredClone(demoSnapshot);
const region = demoQuery.region;

test('the data grid keeps hidden columns and filtered rows apart and merges only identical decisions', () => {
  const snapshot = clone();
  const view = tableView(simulate(snapshot, { principalId: 'analyst', region }), 'orders', snapshot);
  assert.equal(view.outcome, 'partial');
  assert.deepEqual(view.columns.map(column => [column.name, column.status, column.scope.kind]),
    [['id', 'allow', 'allRows'], ['region', 'allow', 'allRows'], ['total', 'allow', 'someRows'], ['customer_email', 'deny', 'hidden']]);
  const jp = view.rows[1].cells;
  assert.equal(jp.find(cell => cell.column === 'total').hiddenBy, 'row');
  assert.equal(jp.find(cell => cell.column === 'customer_email').hiddenBy, 'column');
  assert.deepEqual(view.reasons.map(group => group.columns), [['id', 'region'], ['total'], ['customer_email']]);
  assert.deepEqual(view.reasons[1].records.map(record => record.id), ['g-orders-totals', 'us-totals']);
  assert.equal(view.facts.grantable, 'deny');
});

test('uncertain columns and cells stay uncertain, with the cause that matches the missing evidence', () => {
  const snapshot = clone();
  snapshot.completeness.grants = 'partial';
  snapshot.samples.orders.push({ id: '9007199254740994', region: 'US' });
  const view = tableView(simulate(snapshot, { principalId: 'analyst', region }), 'orders', snapshot);
  assert.equal(view.outcome, 'partial');
  assert.equal(view.anyUnknown, true);
  assert.equal(view.columns.find(column => column.name === 'customer_email').status, 'unknown');
  assert.equal(view.columns.find(column => column.name === 'total').scope.kind, 'someRowsUnknown');
  assert.equal(view.rows[1].cells.find(cell => cell.column === 'total').status, 'unknown');
  const third = view.rows[2].cells.find(cell => cell.column === 'total');
  assert.deepEqual([third.status, third.collected], ['allow', false]);
  assert.ok(view.causes.includes('grantsIncomplete'));
  // The grant option is uncertain too, never shown as "cannot".
  assert.equal(view.facts.grantable, 'unknown');
});

test('a missing sample value leads to the sample fix, not to adding grants', () => {
  const snapshot = clone();
  delete snapshot.samples.orders[0].region;
  const view = tableView(simulate(snapshot, { principalId: 'analyst', region }), 'orders', snapshot);
  const cell = view.rows[0].cells.find(item => item.column === 'total');
  assert.equal(cell.status, 'unknown');
  assert.ok(view.causes.includes('sampleMissing'));
  assert.ok(!view.causes.includes('grantsIncomplete'));
});

test('columns with the same status and condition but different grants get separate reasons', () => {
  const snapshot = clone();
  snapshot.grants = snapshot.grants.map(grant => grant.id === 'g-orders-id' ? { ...grant, columns: { include: ['id'] } } : grant);
  snapshot.grants.push({ id: 'g-orders-region', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'], columns: { include: ['region'] } });
  const view = tableView(simulate(snapshot, { principalId: 'analyst', region }), 'orders', snapshot);
  assert.deepEqual(view.reasons.map(group => group.columns), [['id'], ['region'], ['total'], ['customer_email']]);
});

test('the permissions overview counts hidden objects as denied or undetermined', () => {
  const complete = clone();
  const shown = overview(simulate(complete, { principalId: 'analyst', region }), complete);
  assert.equal(shown.shownCount, 5);
  assert.deepEqual(shown.hidden, { total: 3, unknown: 0, deny: 3 });
  assert.ok(shown.withPermissions.tables[0].entries.find(entry => entry.resource.id === 'orders').permissions.find(item => item.name === 'SELECT').partial);
  const partial = clone();
  partial.completeness.grants = 'partial';
  assert.deepEqual(overview(simulate(partial, { principalId: 'analyst', region }), partial).hidden, { total: 3, unknown: 3, deny: 0 });
});

test('operation answers keep execution, result reading and list denial apart', () => {
  const snapshot = clone();
  const question = { ...defaultQuestion(), kind: 'op' };
  const athena = operationView(simulate(snapshot, buildRequest(question, snapshot).query), question, snapshot);
  assert.equal(athena.status, 'allow');
  assert.equal(athena.steps.length, 8);
  assert.equal(athena.steps.find(step => step.id === 'getDataAccess').actor, 'analyst');
  assert.equal(athena.steps.find(step => step.id === 'resultConfiguration').actor, undefined);
  assert.equal(headlineCode(athena), 'app.op.title.query.allow');

  const read = { ...question, op: { ...question.op, requestJson: JSON.stringify({ operation: { ...JSON.parse(question.op.requestJson).operation, readResults: true } }) } };
  const unknownRead = operationView(simulate(snapshot, buildRequest(read, snapshot).query), read, snapshot);
  assert.equal(headlineCode(unknownRead), 'app.op.title.query.allow.read.unknown');
  const denied = clone();
  denied.iam.push({ id: 'deny-results', principalId: 'analyst', action: 'athena:GetQueryResults', resource: demoQuery.operation.workgroupArn, scope: 'resultRead', status: 'deny' });
  assert.equal(headlineCode(operationView(simulate(denied, buildRequest(read, denied).query), read, denied)), 'app.op.title.query.allow.read.deny');

  const list = { ...question, op: { ...question.op, type: 'GetDatabases', targetId: '', requestJson: '{}' } };
  const listDenied = clone();
  listDenied.iam.push({ id: 'deny-list', principalId: 'analyst', action: 'glue:GetDatabases', resource: '*', status: 'deny' });
  const view = operationView(simulate(listDenied, buildRequest(list, listDenied).query), list, listDenied);
  assert.equal(view.list.requestDenied, view.status === 'deny');
  assert.equal(headlineCode(view), `app.op.title.catalogList.${view.status}${view.status !== 'deny' && !view.list.items.length ? '.empty' : ''}`);
});

test('the grant form allows column and row limits only for SELECT alone on one table', () => {
  const snapshot = clone();
  const draft = { ...emptyDraft('auditor'), resourceId: 'orders', rowsMode: 'filter', predicate: "region = 'US'" };
  assert.deepEqual(draftIssues(draft, snapshot).issues, []);
  const withInsert = { ...draft, permissions: ['SELECT', 'INSERT'] };
  const limit = draftIssues(withInsert, snapshot).issues.find(issue => issue.field === 'limits');
  assert.deepEqual([limit.code, limit.fixes], ['app.grant.issue.limitsNeedSelectOnly', ['keepSelectOnly', 'clearLimits']]);
  assert.deepEqual(applyFix(withInsert, 'keepSelectOnly', snapshot).permissions, ['SELECT']);
  const allTables = { ...draft, kind: 'allTables', resourceId: 'retail' };
  assert.equal(draftIssues(allTables, snapshot).issues.find(issue => issue.field === 'limits').code, 'app.grant.issue.limitsNeedTable');
  const exclude = { ...draft, rowsMode: 'all', columnsMode: 'exclude', columns: ['customer_email'], grantable: true };
  assert.equal(draftIssues(exclude, snapshot).issues[0].code, 'app.grant.issue.grantableExclude');
  const include = { ...exclude, columnsMode: 'include', columns: ['id'] };
  assert.deepEqual(draftIssues(include, snapshot).issues, []);
  assert.equal(draftIssues(include, snapshot).warnings[0].code, 'app.grant.warn.grantableInclude');
  // Every legal draft is accepted by the simulator's own check of proposed grants.
  const { grant, filter } = draftRecords(draft, snapshot);
  assert.deepEqual([grant.filterId, filter.tableId, filter.predicate], [filter.id, 'orders', "region = 'US'"]);
});

test('the form permission lists match the calculation module', async () => {
  const source = await readFile(new URL('../site/grants.mjs', import.meta.url), 'utf8');
  const block = source.match(/const permissions = \{([\s\S]*?)\n\}/)[1];
  const table = Object.fromEntries([...block.matchAll(/(\w+): \[([^\]]*)\]/g)]
    .map(([, type, list]) => [type, [...list.matchAll(/'([A-Z_]+)'/g)].map(match => match[1])]));
  assert.deepEqual(table, permissionsByType);
});

test('a proposed grant with a new row condition sends the filter with the request only', () => {
  const snapshot = clone();
  const draft = { ...emptyDraft('auditor'), resourceId: 'orders', rowsMode: 'filter', predicate: "region = 'JP'" };
  const records = draftRecords(draft, snapshot);
  const question = { ...defaultQuestion(), kind: 'op', op: { ...defaultQuestion().op, type: 'GrantPermissions', requestJson: '{}', proposedGrant: { draft, records } } };
  const request = buildRequest(question, snapshot);
  assert.equal(request.query.operation.grant.filterId, records.filter.id);
  assert.ok(request.snapshot.filters.some(item => item.id === records.filter.id));
  assert.ok(!snapshot.filters.some(item => item.id === records.filter.id));
  const result = simulate(request.snapshot, request.query);
  const grantStep = result.operation.steps.find(step => step.id === 'grant');
  assert.ok(!grantStep.evidence.some(item => item.code === 'grant.missingProposedGrantFilter'));
});

test('deleted and missing selections are reported instead of being replaced', () => {
  const snapshot = clone();
  snapshot.resources = snapshot.resources.filter(item => item.id !== 'orders');
  assert.deepEqual(questionProblems(defaultQuestion(), snapshot).map(item => [item.slot, item.problem]), [['table', 'deleted']]);
  const blank = { schemaVersion: 1, resources: [], principals: [], grants: [] };
  const empty = { ...defaultQuestion(), principalId: '', tableId: '' };
  assert.deepEqual(questionProblems(empty, blank).map(item => [item.slot, item.problem]), [['principal', 'missing'], ['table', 'missing']]);
  // Loading another scenario clears selections it does not have, so they read as missing rather than deleted.
  assert.deepEqual(questionProblems(clearMissing(defaultQuestion(), blank), blank).map(item => item.problem), ['missing', 'missing']);
});

test('results belong to one scenario version, and data and permission views share a result', () => {
  const question = defaultQuestion();
  assert.equal(resultKey(1, question), resultKey(1, { ...question, kind: 'perms', tableId: 'products' }));
  assert.notEqual(resultKey(1, question), resultKey(2, question));
  assert.notEqual(resultKey(1, question), resultKey(1, { ...question, principalId: 'auditor' }));
});

test('the source table view uses the identity that the engine uses for the source table', () => {
  const snapshot = clone();
  const question = { ...defaultQuestion(), kind: 'op' };
  assert.equal(sourceActor(question, snapshot), 'analyst');
  const propagated = { ...question, op: { ...question.op, requestJson: JSON.stringify({ operation: { workgroupMode: 'iamPropagation', propagationPrincipalId: 'auditor' } }) } };
  assert.equal(sourceActor(propagated, snapshot), 'auditor');
  const glue = { ...question, op: { ...question.op, type: 'GlueSparkSelect', requestJson: '{}' } };
  assert.equal(sourceActor(glue, snapshot), null);
});

test('every message the interface uses exists in all three languages', async () => {
  const codes = new Set();
  const dir = new URL('../src/', import.meta.url);
  for (const file of await readdir(dir, { recursive: true })) {
    if (!/\.(jsx?|mjs)$/.test(file)) continue;
    const source = await readFile(new URL(file, dir), 'utf8');
    for (const [, code] of source.matchAll(/\b(?:t|sentence|has)\('((?:app|ui|input)\.[A-Za-z0-9.]+[A-Za-z0-9])'/g)) codes.add(code);
    for (const [, code] of source.matchAll(/code: '((?:app|ui)\.[A-Za-z0-9.]+)'/g)) codes.add(code);
  }
  const statuses = ['allow', 'deny', 'unknown'];
  for (const group of operationGroups) {
    codes.add('app.op.group.' + group.id);
    for (const status of statuses) codes.add(`app.op.title.${group.id}.${status}`);
    for (const type of group.ops) {
      codes.add('ui.ops.' + type);
      codes.add('app.op.hint.' + operationSpec[type].template);
      codes.add('app.ask.op.' + operationSpec[type].template);
    }
  }
  const scenario = await readFile(new URL('components/ScenarioPage.jsx', dir), 'utf8');
  for (const [, id] of scenario.matchAll(/\{ id: '(\w+)', keys:/g)) codes.add('app.section.' + id);
  for (const [, form] of scenario.matchAll(/form: '(\w+)'/g)) if (form !== 'samples') codes.add('app.add.' + form);
  for (const kind of ['data', 'perms', 'op']) codes.add('app.kind.' + kind);
  for (const status of [...statuses, 'notApplicable']) { codes.add('app.status.' + status); codes.add('app.yes.' + status); }
  for (const code of codes) {
    for (const language of Object.keys(messages)) assert.ok(Object.hasOwn(messages[language], code), `${language}: ${code}`);
  }
  assert.ok(codes.size > 200);
});

test('the result export example in the docs is reproduced by the steps it describes', async () => {
  const { resultBlob } = await import('../site/result-export.mjs');
  const exportDoc = await readFile(new URL('../docs/result-export.md', import.meta.url), 'utf8');
  const scenarioDoc = await readFile(new URL('../docs/snapshot.md', import.meta.url), 'utf8');
  const block = text => JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)[1]);
  const example = block(scenarioDoc);
  const scenario = { schemaVersion: example.schemaVersion, principals: example.principals, resources: [], grants: [] };
  const question = { ...defaultQuestion(), kind: 'op', principalId: 'analyst',
    op: { ...defaultQuestion().op, type: 'custom', requestJson: '{"operation":{"type":"GetTable","targetId":"orders"},"context":{}}' } };
  const { query, snapshot } = buildRequest(question, scenario);
  // Same keys in the same order as the documented file.
  assert.equal(JSON.stringify(JSON.parse(await resultBlob(simulate(snapshot, query)).text())), JSON.stringify(block(exportDoc)));
});
