// Interface-model regressions for the third review of the redesigned UI (u113#10, #11, #12).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { validateSnapshot } from '../site/snapshot.mjs';
import { messages } from '../site/i18n.mjs';
import { tableView } from '../src/model/table-view.js';
import { overview } from '../src/model/overview.js';
import { operationView, sourceRequest, sourceUnavailable } from '../src/model/operation-view.js';
import { buildRequest, clearMissing, defaultQuestion, dropObservations, observationFields, reviseQuestion } from '../src/model/question.js';
import { createScenarioWriter } from '../src/model/scenario-writes.js';

const scope = { account: '111122223333', region: 'ap-northeast-1' };
const clone = () => structuredClone(demoSnapshot);
const opQuestion = patch => ({ ...defaultQuestion(), kind: 'op', op: { ...defaultQuestion().op, ...patch } });
const run = (snapshot, question) => simulate(snapshot, buildRequest(question, snapshot).query);

test('u113#10 P2-1: the S3 path slot decides the object; a JSON objectArn cannot point the check elsewhere', () => {
  const snapshot = clone();
  for (const [object, status] of [['selected', 'deny'], ['other', 'allow']]) {
    snapshot.iam.push({ id: object + '-read', principalId: 'analyst', action: 's3:GetObject', scope: 'callerStorage', resource: 'arn:aws:s3:::synthetic-review/' + object, status });
  }
  const operation = { encrypted: false, bucketAccount: scope.account };
  const question = request => opQuestion({ type: 'S3GetObject', path: 's3://synthetic-review/selected', requestJson: JSON.stringify({ operation: request }) });
  const overridden = question({ ...operation, objectArn: 'arn:aws:s3:::synthetic-review/other' });
  assert.equal(Object.hasOwn(buildRequest(overridden, snapshot).query.operation, 'objectArn'), false);
  assert.deepEqual([run(snapshot, question(operation)).operation.status, run(snapshot, overridden).operation.status], ['deny', 'deny']);
});

test('u113#10 P2-2 / #11 P2-1: replacing the scenario drops every observation, also from a draft that cannot be read yet', () => {
  const predicateResults = [{ id: 'old', principalId: 'analyst', resourceId: 'orders', mode: 'RLS', predicate: 'TRUE', sampleIndex: 0, status: 'allow' }];
  const request = {
    operation: { workgroupMode: 'iam', evidence: { resultConfiguration: { id: 'old', status: 'allow' } } },
    context: { attributes: { 'context.iam.department': 'sales' }, predicateResults, attachmentMatches: [{ id: 'old' }] },
  };
  const question = opQuestion({ requestJson: JSON.stringify(request) });
  const dropped = JSON.parse(dropObservations(question).op.requestJson);
  assert.deepEqual(dropped, { operation: { workgroupMode: 'iam' }, context: { attributes: { 'context.iam.department': 'sales' } } });
  assert.deepEqual(JSON.parse(clearMissing(question, clone()).op.requestJson), dropped);

  // An unfinished draft keeps its text but is marked; repairing it removes the observations before any calculation.
  const draft = JSON.stringify(request).slice(0, -1);
  const replaced = dropObservations(opQuestion({ requestJson: draft }));
  assert.deepEqual([replaced.op.requestJson, replaced.op.observationsDropped], [draft, observationFields]);
  assert.throws(() => buildRequest(replaced, clone()));
  const repaired = reviseQuestion(replaced, { ...replaced, op: { ...replaced.op, requestJson: draft + '}' } });
  assert.deepEqual([JSON.parse(repaired.op.requestJson), repaired.op.observationsDropped], [dropped, undefined]);
  // Even a marked question built directly never sends the observations.
  const built = buildRequest({ ...replaced, op: { ...replaced.op, requestJson: draft + '}' } }, clone()).query;
  assert.deepEqual([built.operation.evidence, built.context.predicateResults, built.context.attributes], [undefined, undefined, request.context.attributes]);
  // After the repair the user's own new observations are theirs again.
  const own = reviseQuestion(repaired, { ...repaired, op: { ...repaired.op, requestJson: JSON.stringify(request) } });
  assert.ok(JSON.parse(own.op.requestJson).operation.evidence);
});

test('u113#10 P2-3: a source checked through IAM gets no Lake Formation data view, and says so', () => {
  const hybrid = clone();
  Object.assign(hybrid.resources.find(item => item.id === 'orders'), { registration: 'hybrid', iamAllowedPrincipals: true, storageEncrypted: false, bucketAccount: scope.account });
  hybrid.locations[0].mode = 'hybrid';
  hybrid.grants = hybrid.grants.filter(item => !['g-orders-id', 'g-orders-totals'].includes(item.id));
  hybrid.iam.push({ id: 'read-orders-iam', principalId: 'analyst', action: 's3:GetObject', scope: 'sourceStorage', resource: 'arn:aws:s3:::synthetic-retail/orders/file', status: 'allow' });
  const result = simulate(hybrid, { ...demoQuery, operation: { ...demoQuery.operation, columns: ['id'], sourcePath: 's3://synthetic-retail/orders/file' } });
  assert.equal(result.operation.status, 'allow');
  assert.equal(sourceRequest(result), null);
  assert.deepEqual(sourceUnavailable(result), { kind: 'iam' });
  assert.deepEqual(sourceRequest(simulate(clone(), demoQuery))?.actor, 'analyst');
});

test('u113#10 P3-1 / #12 P2-1: the data view reads undetermined rows only from rowRange, even when the condition reads TRUE', () => {
  const scenario = policy => {
    const snapshot = clone();
    snapshot.grants = snapshot.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
    snapshot.grants.push({ id: 'g-all', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
    snapshot.rlsPolicies.push({ ...scope, id: 'rls', name: 'Synthetic', catalogId: 'catalog', attachmentColumns: [], predicate: 'TRUE', ...policy });
    snapshot.rlsAttachments.push({ ...scope, id: 'bind', policyId: 'rls', selector: { type: 'named', resourceId: 'orders' }, scope: { type: 'default' } });
    delete snapshot.samples.orders;
    assert.deepEqual(validateSnapshot(snapshot), []);
    return snapshot;
  };
  const view = snapshot => tableView(simulate(snapshot, { principalId: 'analyst', region: scope.region }), 'orders', snapshot);
  const known = view(scenario({ status: 'VALID' }));
  assert.deepEqual([known.outcome, known.anyUnknown, known.columns[0].scope.kind], ['all', false, 'allRows']);
  const missing = view(scenario({}));
  assert.deepEqual([missing.outcome, missing.anyUnknown, missing.columns[0].scope], ['partial', true, { kind: 'someRowsUnknown', predicate: undefined }]);
  const missingSnapshot = scenario({});
  const ov = overview(simulate(missingSnapshot, { principalId: 'analyst', region: scope.region }), missingSnapshot);
  const orders = ov.withPermissions.tables.flatMap(section => section.entries).find(entry => entry.resource.id === 'orders');
  assert.equal(orders.permissions.find(item => item.name === 'SELECT').partial, true, 'the overview does not call it the whole table');
  // A subquery without samples is undetermined too.
  const subquery = scenario({ predicate: 'EXISTS (SELECT 1 FROM retail.products)', referenceTableIds: ['products'], status: 'VALID' });
  assert.equal(view(subquery).columns[0].scope.kind, 'someRowsUnknown');
});

test('u113#11 P2-2: a cancelled write never applies, even when its reply arrives', async () => {
  let scenario = { snapshot: { grants: ['a', 'b'] }, version: 1 };
  const writer = createScenarioWriter({ current: () => scenario, commit: snapshot => { scenario = { snapshot, version: 2 }; }, stale: 'stale', pending: 'pending' });
  const controller = new AbortController();
  let release;
  const write = writer.write(() => new Promise(resolve => { release = () => resolve({ grants: ['b'] }); }), undefined, controller.signal);
  controller.abort(new Error('cancelled'));
  release();
  await assert.rejects(write, /cancelled/);
  assert.deepEqual([scenario.snapshot.grants, writer.pending()], [['a', 'b'], false]);
  await writer.write(async () => ({ grants: ['b'] }));
  assert.deepEqual(scenario.snapshot.grants, ['b']);
});

test('u113#12 P2-2: the timeline names the reader of the source step from sourcePrincipal, not the grantee group', () => {
  const snapshot = clone();
  snapshot.principals.push({ ...scope, id: 'reporting-team', name: 'Synthetic Reporting Team', type: 'group' });
  snapshot.principals.find(item => item.id === 'analyst').groups = ['reporting-team'];
  snapshot.grants = snapshot.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
  snapshot.grants.push({ id: 'g-team', principalId: 'reporting-team', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
  const question = opQuestion({});
  const view = operationView(run(snapshot, question), question, snapshot);
  assert.equal(view.steps.find(step => step.id === 'source').actor, 'analyst');
});

test('u113#12 P2-3: the database slot of GetTables owns databaseId', () => {
  const question = json => opQuestion({ type: 'GetTables', targetId: 'retail', requestJson: JSON.stringify(json) });
  const overridden = question({ operation: { databaseId: 'default' } });
  assert.equal(Object.hasOwn(buildRequest(overridden, clone()).query.operation, 'databaseId'), false);
  const [plain, withJson] = [question({}), overridden].map(item => run(clone(), item).operation);
  assert.deepEqual([withJson.status, withJson.targetId], [plain.status, plain.targetId]);
  assert.equal(plain.targetId, 'retail');
});

test('u113#12 P3-1: a link whose target is missing reads as a target problem, not as an unknown identity', () => {
  const snapshot = clone();
  snapshot.resources.push({ ...scope, id: 'dangling', name: 'dangling_orders', type: 'tableLink', parentId: 'default', targetId: 'missing-orders', targetStatus: 'missing' });
  const result = run(snapshot, opQuestion({ targetId: 'dangling' }));
  assert.deepEqual(sourceUnavailable(result), { kind: 'target' });
  for (const code of ['app.op.sourceTargetUnresolved', 'app.op.sourceIam', 'app.op.sourceAccessUnknown', 'app.data.sum.rowsUnknown']) {
    for (const language of Object.keys(messages)) assert.ok(messages[language][code], `${language}: ${code}`);
  }
});

test('u113#12 P3-2: the export guide describes every query type with sourcePrincipal and when targetId is left out', async () => {
  const doc = await readFile(new URL('../docs/result-export.md', import.meta.url), 'utf8');
  for (const type of ['AthenaSelect', 'GlueSparkSelect', 'SpectrumSelect', 'EngineSelect']) assert.ok(doc.includes(type), type);
  assert.match(doc, /sourceAccess/);
  assert.match(doc, /targetId[^。]*省略/);
  for (const type of ['SpectrumSelect', 'EngineSelect']) {
    const operation = simulate(clone(), { principalId: 'analyst', operation: { type, targetId: 'orders', executionPrincipalId: 'auditor' } }).operation;
    assert.deepEqual(operation.sourcePrincipal, { id: 'auditor' }, type);
  }
});
