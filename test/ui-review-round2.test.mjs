// Interface-model regressions for the accepted findings of the second review of the redesigned UI (u113#5, #6, #7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { messages } from '../site/i18n.mjs';
import { tableView } from '../src/model/table-view.js';
import { operationView, sourceRequest, sourceUnavailable } from '../src/model/operation-view.js';
import { buildRequest, defaultQuestion, dropObservations, reviseQuestion, targetColumns } from '../src/model/question.js';
import { draftIssues, draftRecords, emptyDraft, savedProposalDraft } from '../src/model/grant-form.js';
import { createScenarioWriter } from '../src/model/scenario-writes.js';

const scope = { account: '111122223333', region: 'ap-northeast-1' };
const clone = () => structuredClone(demoSnapshot);
const opQuestion = patch => ({ ...defaultQuestion(), kind: 'op', op: { ...defaultQuestion().op, ...patch } });
const evidenceOf = question => JSON.parse(question.op.requestJson).operation.evidence;

test('#5 P2-1 / #6 P2-1 / #7 P2-1: a replacement that does not wait wins over a pending write, which then ends as stale', async () => {
  let scenario = { snapshot: { name: 'old' }, version: 1 };
  let release;
  const writer = createScenarioWriter({
    current: () => scenario, commit: snapshot => { scenario = { snapshot, version: scenario.version + 1 }; }, stale: 'stale', pending: 'pending',
  });
  const applied = [];
  const importing = writer.write(() => new Promise(resolve => { release = () => resolve({ name: 'imported' }); }), snapshot => applied.push(snapshot.name));
  // A blank scenario replaces the current one at once and releases the lock.
  writer.abandon();
  scenario = { snapshot: { name: 'blank' }, version: scenario.version + 1 };
  assert.equal(writer.pending(), false);
  // A new write can start; the late import reply is then dropped without touching the new write's lock.
  let releaseEdit;
  const edit = writer.write(() => new Promise(resolve => { releaseEdit = () => resolve({ name: 'edited' }); }));
  release();
  await assert.rejects(importing, error => error === 'stale');
  assert.deepEqual(applied, []);
  assert.equal(writer.pending(), true, 'the stale reply does not release the newer write');
  releaseEdit();
  await edit;
  assert.deepEqual([scenario.snapshot.name, writer.pending()], ['edited', false]);
});

test('#5 P2-2 / #6 P2-2: shortcuts, the list share type and whole-scenario replacement drop observations', () => {
  const question = opQuestion({});
  // The Auditor shortcut changes the identity (as the page applies it), so the old observation goes.
  const shortcut = reviseQuestion(question, { ...question, kind: 'perms', principalId: 'auditor', databaseId: 'retail' });
  assert.equal(evidenceOf({ ...shortcut, kind: 'op' }), undefined);
  // The share type scopes list requests.
  const list = opQuestion({ type: 'SearchTables', targetId: '', shareType: 'FEDERATED',
    requestJson: JSON.stringify({ operation: { evidence: { listScope: { id: 'old-scope', status: 'allow' } } } }) });
  const away = reviseQuestion(list, { ...list, op: { ...list.op, shareType: 'LOCAL' } });
  const back = reviseQuestion(away, { ...away, op: { ...away.op, shareType: 'FEDERATED' } });
  assert.equal(evidenceOf(back), undefined);
  assert.equal(simulate(demoSnapshot, buildRequest(back, demoSnapshot).query).operation.status, 'unknown');
  // A whole scenario applied as JSON keeps the selections and request parameters but not the observation.
  const replaced = clone();
  replaced.principals.find(item => item.id === 'analyst').arn = 'arn:aws:iam::111122223333:role/ReplacementAnalyst';
  const kept = dropObservations(question);
  assert.deepEqual([kept.principalId, kept.op.targetId, evidenceOf(kept)], ['analyst', 'orders', undefined]);
  assert.equal(JSON.parse(kept.op.requestJson).operation.workgroupMode, 'iam');
  assert.equal(simulate(replaced, buildRequest(kept, replaced).query).operation.status, 'unknown');
});

test('#5 P2-3 / #7 P2-2: the source table view uses the identity the calculation reports, also for group grants', () => {
  const snapshot = clone();
  snapshot.principals.push({ ...scope, id: 'reporting-team', type: 'group' });
  snapshot.principals.find(item => item.id === 'analyst').groups = ['reporting-team'];
  snapshot.grants = snapshot.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
  snapshot.grants.push({ id: 'g-team', principalId: 'reporting-team', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
  const result = simulate(snapshot, buildRequest(opQuestion({}), snapshot).query);
  assert.deepEqual(sourceRequest(result), { actor: 'analyst', tableId: 'orders', query: { principalId: 'analyst', context: {} } });
  const glue = opQuestion({ type: 'GlueSparkSelect', requestJson: '{}' });
  const unresolved = simulate(snapshot, buildRequest(glue, snapshot).query);
  assert.equal(sourceRequest(unresolved), null);
  assert.equal(sourceUnavailable(unresolved).kind, 'identity');
  assert.equal(sourceUnavailable(unresolved).reason.code, 'operation.sourcePrincipalUnresolved');
});

test('#5 P2-4: a query on a table link offers the columns of the linked table', () => {
  const snapshot = clone();
  snapshot.resources.push({ ...scope, id: 'orders-link', name: 'orders_link', type: 'tableLink', parentId: 'default', targetId: 'orders' });
  assert.deepEqual(targetColumns(snapshot, 'orders-link'), ['id', 'region', 'total', 'customer_email']);
  assert.deepEqual(targetColumns(snapshot, 'orders'), ['id', 'region', 'total', 'customer_email']);
  const question = opQuestion({ targetId: 'orders-link', columns: ['customer_email'] });
  const source = simulate(snapshot, buildRequest(question, snapshot).query).operation.steps.find(step => step.id === 'source');
  assert.equal(source.status, 'deny');
});

test('#5 P2-5: a single-target slot also removes targetIds from the request JSON', () => {
  const question = opQuestion({ type: 'GetTable', targetId: 'orders', requestJson: '{"operation":{"targetIds":["products"]}}' });
  const { query } = buildRequest(question, demoSnapshot);
  assert.equal(Object.hasOwn(query.operation, 'targetIds'), false);
  const operation = simulate(demoSnapshot, query).operation;
  assert.deepEqual([operation.targetId, operation.status], ['orders', 'allow']);
});

test('#5 P3-1: a proposed grant saved with a new row condition reopens without a column conflict', () => {
  const snapshot = clone();
  const draft = { ...emptyDraft('auditor'), resourceId: 'orders', columnsMode: 'include', columns: ['id'], rowsMode: 'filter', predicate: "region = 'US'" };
  const { filter } = draftRecords(draft, snapshot);
  const saved = { ...snapshot, filters: [...snapshot.filters, filter] };
  const reopened = savedProposalDraft(draft, filter);
  assert.deepEqual([reopened.rowsMode, reopened.filterId, reopened.columnsMode, reopened.columns], ['existing', filter.id, 'all', []]);
  assert.deepEqual(draftIssues(reopened, saved).issues, []);
  assert.deepEqual(draftRecords(reopened, saved).grant.filterId, filter.id);
});

test('#5 P3-2: an empty list reads by the request status', () => {
  const partial = clone();
  partial.completeness.grants = 'partial';
  const list = opQuestion({ type: 'GetDatabases', targetId: '', requestJson: '{}' });
  const unknown = operationView(simulate(partial, buildRequest(list, partial).query), list, partial);
  assert.deepEqual([unknown.status, unknown.list.items.length, unknown.list.unresolved.length, unknown.list.emptyCode], ['unknown', 0, 2, 'app.op.listEmptyUnknown']);
  // The view only reads the status, so a synthetic allowed and empty result is enough here.
  const allowed = operationView({ query: { operation: { type: 'GetDatabases' } }, operation: { status: 'allow', steps: [], items: [] } }, list, clone());
  assert.equal(allowed.list.emptyCode, 'app.op.listEmpty');
  for (const language of Object.keys(messages)) assert.ok(messages[language]['app.op.listEmptyUnknown'], language);
});

test('#7 P3-1: a revoked grant with an undetermined condition does not make a known row range uncertain', () => {
  const snapshot = clone();
  snapshot.grants.push({ id: 'g-revoked', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'],
    columns: { include: ['total'] }, condition: { status: 'unknown' }, revoked: true });
  const view = tableView(simulate(snapshot, { principalId: 'analyst', region: demoQuery.region }), 'orders', snapshot);
  assert.deepEqual(view.columns.find(column => column.name === 'total').scope.kind, 'someRows');
  assert.equal(view.anyUnknown, false);
  const partial = clone();
  partial.completeness.grants = 'partial';
  const uncertain = tableView(simulate(partial, { principalId: 'analyst', region: demoQuery.region }), 'orders', partial);
  assert.equal(uncertain.columns.find(column => column.name === 'total').scope.kind, 'someRowsUnknown');
});
