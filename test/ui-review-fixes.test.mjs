// Interface-model regressions for the accepted review findings of the redesigned UI (u110#5, #6, #7).
// Every expected state below is stated explicitly; none is derived from the value under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { contentSecurityPolicy } from '../scripts/csp.mjs';
import { tableView } from '../src/model/table-view.js';
import { operationView, sourceRequest } from '../src/model/operation-view.js';
import {
  buildRequest, clearMissing, defaultQuestion, operationSpec, questionProblems, reviseQuestion,
} from '../src/model/question.js';
import { allowedPermissions, applyFix, draftIssues, draftRecords, emptyDraft, grantableBlocked } from '../src/model/grant-form.js';
import { editRows, cellText, samplesFromEdits } from '../src/model/samples.js';
import { createScenarioWriter } from '../src/model/scenario-writes.js';

const clone = () => structuredClone(demoSnapshot);
const region = demoQuery.region;
const opQuestion = patch => ({ ...defaultQuestion(), kind: 'op', op: { ...defaultQuestion().op, ...patch } });
const json = value => JSON.stringify(value);

test('#5 P2-1 / #7 P2-1: a scenario write applies only to the version it started from, one at a time', async () => {
  let scenario = { snapshot: { grants: ['a', 'b', 'c'] }, version: 1 };
  const releases = [];
  const writer = createScenarioWriter({
    current: () => scenario,
    commit: snapshot => { scenario = { snapshot, version: scenario.version + 1 }; },
    stale: 'stale', pending: 'pending',
  });
  const remove = id => writer.write(snapshot => new Promise(resolve => releases.push(() => resolve({ grants: snapshot.grants.filter(item => item !== id) }))));
  const first = remove('a');
  // A second write while the first is pending is refused instead of overwriting it later.
  await assert.rejects(remove('b'), error => error === 'pending');
  assert.equal(writer.pending(), true);
  releases.shift()();
  await first;
  assert.deepEqual(scenario.snapshot.grants, ['b', 'c']);
  assert.equal(writer.pending(), false);
  const second = remove('b');
  releases.shift()();
  await second;
  assert.deepEqual(scenario.snapshot.grants, ['c']);

  // When the scenario changes while the worker validates, the result is dropped and the newer scenario stays.
  const late = remove('c');
  scenario = { snapshot: { grants: ['x'] }, version: scenario.version + 1 };
  releases.shift()();
  await assert.rejects(late, error => error === 'stale');
  assert.deepEqual(scenario.snapshot.grants, ['x']);
  assert.equal(writer.pending(), false);
});

test('#5 P2-2 / #7 P2-4: saving samples unchanged keeps every value, type and missing field', () => {
  const columns = ['id', 'region', 'total', 'n'];
  const rows = [
    { id: '', region: 'NULL', total: '154.00', n: 123 },
    { id: '7', region: null, n: 0 },
  ];
  const edits = editRows(rows);
  assert.deepEqual(edits.map(row => columns.map(name => cellText(row, name))), [['""', '"NULL"', '154.00', '123'], ['7', 'NULL', '', '0']]);
  assert.deepEqual(samplesFromEdits(edits), rows);
  // Only the edited cell is re-encoded; the empty string, the string NULL and the number stay as they were.
  const one = editRows(rows);
  one[0].edits.total = '99.10';
  one[1].edits.n = '5';
  assert.deepEqual(samplesFromEdits(one), [
    { id: '', region: 'NULL', total: '99.10', n: 123 },
    { id: '7', region: null, n: 5 },
  ]);
  // Edited text: blank is "not collected", NULL is SQL NULL, a quoted JSON string is that exact string.
  const added = editRows([]);
  added.push({ original: undefined, edits: { id: '', region: 'NULL', total: '"NULL"', n: '""' } });
  assert.deepEqual(samplesFromEdits(added), [{ region: null, total: 'NULL', n: '' }]);
});

test('#5 P2-3 / #7 P2-2: an existing data filter and form column limits cannot be combined, and its excluded columns block regranting', () => {
  const snapshot = clone();
  snapshot.filters.push({ id: 'no-email', tableId: 'orders', columns: { exclude: ['customer_email'] }, predicate: "region = 'US'" });
  const base = { ...emptyDraft('auditor'), resourceId: 'orders', rowsMode: 'existing', filterId: 'us-totals' };
  assert.deepEqual(draftIssues(base, snapshot).issues, []);
  const both = { ...base, columnsMode: 'include', columns: ['id'] };
  const conflict = draftIssues(both, snapshot).issues.find(issue => issue.field === 'filterColumns');
  assert.deepEqual([conflict.code, conflict.fixes], ['app.grant.issue.existingFilterColumns', ['allColumns', 'rowsAll']]);
  assert.deepEqual(draftIssues(applyFix(both, 'allColumns', snapshot), snapshot).issues, []);
  assert.deepEqual(draftIssues(applyFix(both, 'rowsAll', snapshot), snapshot).issues, []);
  assert.deepEqual(applyFix(both, 'rowsAll', snapshot).columns, ['id']);

  const excluded = { ...base, filterId: 'no-email', grantable: true };
  assert.equal(grantableBlocked(excluded, snapshot), true);
  assert.equal(draftIssues(excluded, snapshot).issues[0].code, 'app.grant.issue.grantableExclude');
  // The proposed-grant check (R5) agrees: an existing filter with excluded columns cannot carry the grant option.
  const records = draftRecords({ ...excluded, grantable: true }, snapshot);
  const question = opQuestion({ type: 'GrantPermissions', requestJson: '{}', proposedGrant: { draft: excluded, records } });
  const step = simulate(snapshot, buildRequest(question, snapshot).query).operation.steps.find(item => item.id === 'grant');
  assert.ok(step.evidence.some(item => item.code === 'grant.excludedColumnGrantOption'));
  const included = { ...base, grantable: true };
  assert.equal(grantableBlocked(included, snapshot), false);
  assert.equal(draftIssues(included, snapshot).warnings[0].code, 'app.grant.warn.grantableInclude');
});

test('#5 P2-4 / #7 P2-3: the source table view keeps the request context and takes identity and table from the result', () => {
  const snapshot = clone();
  snapshot.grants.push({ id: 'g-aud', principalId: 'auditor', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'], condition: { tags: { department: ['sales'] } } });
  const operation = { ...JSON.parse(defaultQuestion().op.requestJson).operation, workgroupMode: 'iamPropagation', propagationPrincipalId: 'auditor' };
  const question = opQuestion({ requestJson: json({ operation, context: { attributes: { 'context.iam.department': 'sales' } } }) });
  const result = simulate(snapshot, buildRequest(question, snapshot).query);
  assert.equal(result.operation.steps.find(step => step.id === 'source').status, 'allow');
  const source = sourceRequest(result, snapshot);
  assert.deepEqual([source.actor, source.tableId], ['auditor', 'orders']);
  assert.deepEqual(source.query, { principalId: 'auditor', context: { attributes: { 'context.iam.department': 'sales' } } });
  const view = tableView(simulate(snapshot, source.query), source.tableId, snapshot);
  assert.deepEqual(view.columns.map(column => column.status), ['allow', 'allow', 'allow', 'allow']);
  // The identity of the plain IAM workgroup is the caller; a Glue job without an execution role has none.
  assert.equal(sourceRequest(simulate(clone(), buildRequest(opQuestion({}), clone()).query), clone()).actor, 'analyst');
  const glue = opQuestion({ type: 'GlueSparkSelect', requestJson: '{}' });
  assert.equal(sourceRequest(simulate(clone(), buildRequest(glue, clone()).query), clone()), null);
});

test('#5 P2-5: observations in the request JSON are dropped when the selectors, the operation or the scenario change', () => {
  const question = opQuestion({});
  const evidenceOf = value => JSON.parse(value.op.requestJson).operation.evidence;
  assert.ok(evidenceOf(question));
  for (const next of [
    { ...question, principalId: 'auditor' },
    { ...question, op: { ...question.op, targetId: 'products' } },
    { ...question, op: { ...question.op, columns: ['id'] } },
  ]) assert.equal(evidenceOf(reviseQuestion(question, next)), undefined);
  // Other request parameters stay.
  assert.equal(JSON.parse(reviseQuestion(question, { ...question, principalId: 'auditor' }).op.requestJson).operation.workgroupMode, 'iam');
  // A change that does not touch the request scope keeps the observation.
  assert.ok(evidenceOf(reviseQuestion(question, { ...question, op: { ...question.op, shareType: 'LOCAL' } })));
  // A new operation starts from an empty request, as before.
  assert.deepEqual(JSON.parse(reviseQuestion(question, { ...question, op: { ...question.op, type: 'GetTable' } }).op.requestJson), { operation: {}, context: {} });
  // Another scenario never inherits observations.
  assert.equal(evidenceOf(clearMissing(question, clone())), undefined);
  // An incomplete edit is left for the user to finish.
  const typing = { ...question, op: { ...question.op, requestJson: '{"operation": {' } };
  assert.equal(reviseQuestion(typing, { ...typing, principalId: 'auditor' }).op.requestJson, '{"operation": {');
  // With the observation gone the same Athena request is no longer fully confirmed.
  const snapshot = clone();
  const revised = reviseQuestion(question, { ...question, op: { ...question.op, columns: ['id'] } });
  assert.equal(simulate(snapshot, buildRequest(revised, snapshot).query).operation.status, 'unknown');
});

test('#5 P2-6: deleted recipients, resources, expressions and filters of a proposed grant are reported', () => {
  const snapshot = clone();
  const proposal = draft => ({ draft, records: draftRecords(draft, snapshot) });
  const named = proposal({ ...emptyDraft('auditor'), resourceId: 'orders', rowsMode: 'existing', filterId: 'us-totals' });
  const question = opQuestion({ type: 'GrantPermissions', requestJson: '{}', proposedGrant: named });
  assert.deepEqual(questionProblems(question, snapshot), []);
  const without = (key, id) => ({ ...snapshot, [key]: snapshot[key].filter(item => item.id !== id) });
  const problems = (value, scenario) => questionProblems(value, scenario).map(item => [item.slot, item.problem, item.id]);
  assert.deepEqual(problems(question, without('principals', 'auditor')), [['recipient', 'deleted', 'auditor']]);
  assert.deepEqual(problems(question, without('resources', 'orders')), [['grantResource', 'deleted', 'orders']]);
  assert.deepEqual(problems(question, without('filters', 'us-totals')), [['grantFilter', 'deleted', 'us-totals']]);
  const tag = opQuestion({ type: 'GrantPermissions', requestJson: '{}', proposedGrant: proposal({ ...emptyDraft('auditor'), kind: 'tagPolicy', expressionId: 'public-sales' }) });
  assert.deepEqual(problems(tag, without('expressions', 'public-sales')), [['grantExpression', 'deleted', 'public-sales']]);
  // A new row condition travels with the request; it is not looked up in the scenario.
  const fresh = opQuestion({ type: 'GrantPermissions', requestJson: '{}', proposedGrant: proposal({ ...emptyDraft('auditor'), resourceId: 'orders', rowsMode: 'filter', predicate: "region = 'JP'" }) });
  assert.deepEqual(questionProblems(fresh, snapshot), []);
  // The form reports the same deleted references.
  assert.ok(draftIssues(named.draft, without('filters', 'us-totals')).issues.some(issue => issue.field === 'filterId' && issue.code === 'app.grant.issue.deleted'));
  assert.ok(draftIssues(named.draft, without('principals', 'auditor')).issues.some(issue => issue.field === 'principalId' && issue.code === 'app.grant.issue.deleted'));
});

test('#5 P2-7: the column slot is the only source of query columns', () => {
  const snapshot = clone();
  const withJsonColumns = opQuestion({ columns: [], requestJson: json({ operation: { columns: ['total'] }, context: {} }) });
  assert.equal(Object.hasOwn(buildRequest(withJsonColumns, snapshot).query.operation, 'columns'), false);
  const picked = { ...withJsonColumns, op: { ...withJsonColumns.op, columns: ['id'] } };
  assert.deepEqual(buildRequest(picked, snapshot).query.operation.columns, ['id']);
  // The same holds for the other slots: request JSON cannot override what the sentence shows.
  const target = opQuestion({ type: 'GetTable', targetId: 'orders', requestJson: json({ operation: { targetId: 'products' } }) });
  assert.equal(buildRequest(target, snapshot).query.operation.targetId, 'orders');
});

test('#5 P2-8: an LF-Tag grant targets databases or tables, with the permissions and resourceType of that choice', () => {
  const snapshot = clone();
  const database = { ...emptyDraft('auditor'), kind: 'tagPolicy', expressionId: 'public-sales', tagResourceType: 'database', permissions: ['CREATE_TABLE'] };
  assert.ok(allowedPermissions(database, snapshot).includes('CREATE_TABLE'));
  assert.ok(!allowedPermissions(database, snapshot).includes('SELECT'));
  assert.deepEqual(draftIssues(database, snapshot).issues, []);
  assert.equal(draftRecords(database, snapshot).grant.selector.resourceType, 'database');
  const table = { ...database, tagResourceType: 'table' };
  assert.equal(draftIssues(table, snapshot).issues[0].code, 'app.grant.issue.permissionNotForResource');
  assert.equal(draftRecords({ ...table, permissions: ['SELECT'] }, snapshot).grant.selector.resourceType, 'table');
  // The database-level grant is accepted by the scenario check and grants CREATE_TABLE on the matching database.
  snapshot.resources.find(item => item.id === 'retail').tags = { department: 'sales', category: 'public' };
  snapshot.grants.push(draftRecords(database, snapshot).grant);
  const retail = simulate(snapshot, { principalId: 'auditor', region }).resources.find(item => item.resource.id === 'retail');
  assert.equal(retail.permissions.CREATE_TABLE.status, 'allow');
});

test('#5 P2-9: operation targets include the Resource Links the calculation supports', () => {
  assert.deepEqual(operationSpec.GetTable.target, ['table', 'view', 'tableLink']);
  assert.deepEqual(operationSpec.GetDatabase.target, ['database', 'databaseLink']);
  assert.deepEqual(operationSpec.GetTables.target, ['database', 'databaseLink']);
  assert.deepEqual(operationSpec.AthenaSelect.target, ['table', 'view', 'tableLink']);
  const snapshot = clone();
  snapshot.resources.push({ account: '111122223333', region, id: 'orders-link', name: 'orders_link', type: 'tableLink', parentId: 'default', targetId: 'orders' });
  snapshot.completeness.resources = 'complete';
  const question = opQuestion({ type: 'GetTable', targetId: 'orders-link', requestJson: '{}' });
  assert.deepEqual(questionProblems(question, snapshot), []);
  const result = simulate(snapshot, buildRequest(question, snapshot).query);
  assert.equal(result.query.operation.targetId, 'orders-link');
  assert.equal(result.operation.targetId, 'orders');
});

test('#5 P2-10: operation answers keep every unresolved list item with its evidence and the view range data', () => {
  const snapshot = clone();
  snapshot.completeness.grants = 'partial';
  const list = opQuestion({ type: 'GetDatabases', targetId: '', requestJson: '{}' });
  const view = operationView(simulate(snapshot, buildRequest(list, snapshot).query), list, snapshot);
  assert.deepEqual(view.list.unresolved.map(item => item.id), ['retail', 'default']);
  assert.ok(view.list.unresolved.every(item => item.status === 'unknown' && item.evidence.length > 0));

  const views = clone();
  views.resources.push({ account: '111122223333', region, id: 'us-orders', name: 'us_orders', type: 'view', parentId: 'retail', catalogId: 'catalog',
    viewType: 'athena', viewPredicate: "region = 'US'", columns: [{ name: 'id', type: 'bigint' }, { name: 'region', type: 'string' }],
    viewSources: ['orders'], encryption: { type: 'none' } });
  views.grants.push({ id: 'g-view', principalId: 'analyst', selector: { type: 'named', resourceId: 'us-orders' }, permissions: ['SELECT'] });
  views.samples['us-orders'] = [{ id: '1', region: 'US' }, { id: '2', region: 'JP' }];
  const query = opQuestion({ targetId: 'us-orders', columns: ['id'] });
  const range = operationView(simulate(views, buildRequest(query, views).query), query, views).viewRange;
  assert.equal(range.status, 'allow');
  assert.deepEqual(range.table.columns.map(column => [column.name, column.status, column.predicate]),
    [['id', 'allow', "region = 'US'"], ['region', 'allow', "region = 'US'"]]);
  assert.deepEqual(range.table.rows.map(row => row.cells.map(cell => [cell.status, cell.value])),
    [[['allow', '1'], ['allow', 'US']], [['deny', '2'], ['deny', 'JP']]]);
});

test('#5 P2-11 / #7 P3-1: a literal question mark in a row condition is a known range; uncertainty comes from the evidence status', () => {
  const literal = clone();
  literal.filters = [{ ...literal.filters[0], predicate: "region = '?'" }];
  const known = tableView(simulate(literal, { principalId: 'analyst', region }), 'orders', literal);
  const total = known.columns.find(column => column.name === 'total');
  assert.deepEqual([total.status, total.predicate, total.scope.kind], ['allow', "region = '?'", 'someRows']);
  assert.equal(known.anyUnknown, false);
  const partial = clone();
  partial.completeness.grants = 'partial';
  const unsure = tableView(simulate(partial, { principalId: 'analyst', region }), 'orders', partial);
  assert.equal(unsure.columns.find(column => column.name === 'total').scope.kind, 'someRowsUnknown');
  // id and region are visible on every row even though the collection is partial.
  assert.deepEqual(unsure.columns.filter(column => ['id', 'region'].includes(column.name)).map(column => column.scope.kind), ['allRows', 'allRows']);
});

test('#6 P3-1 / #7 P3-2: the built CSP is checked against a fixed policy, not the constant the build uses', async () => {
  const smoke = await readFile(new URL('../scripts/smoke.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(smoke, /import [^\n]*csp\.mjs/);
  const expected = smoke.match(/const expectedPolicy = "([^"]+)"/)?.[1];
  assert.equal(expected, "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'");
  assert.equal(contentSecurityPolicy, expected);
});

test('#6 P3-2 / P3-3: Pages deploys the checked dist without rebuilding and without extra Pages permissions', async () => {
  const workflow = await readFile(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /configure-pages/);
  assert.doesNotMatch(workflow, /pages: read/);
  assert.equal(workflow.match(/npm run build/g).length, 1);
  const check = workflow.slice(workflow.indexOf('  check:'), workflow.indexOf('  deploy:'));
  assert.ok(check.indexOf('scripts/smoke.mjs') < check.indexOf('upload-pages-artifact'));
  assert.match(workflow.slice(workflow.indexOf('  deploy:')), /needs: check/);
});

test('new interface text exists in all three languages', async () => {
  const { messages } = await import('../site/i18n.mjs');
  const codes = ['app.grant.fix.allColumns', 'app.grant.fix.rowsAll', 'app.grant.tagMatches.table', 'app.grant.tagMatches.database',
    'app.ask.deletedHint.grantResource', 'app.ask.deletedHint.grantExpression', 'app.ask.deletedHint.grantFilter', 'app.write.pending', 'app.write.stale'];
  for (const code of codes) for (const language of Object.keys(messages)) assert.ok(messages[language][code], `${language}: ${code}`);
});
