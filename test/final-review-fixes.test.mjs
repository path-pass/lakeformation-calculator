// Regressions for the final code review of the redesigned UI (u113#14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { validateSnapshot } from '../site/snapshot.mjs';
import { messages } from '../site/i18n.mjs';
import { buildRequest, defaultQuestion, dropObservations, observationFields, reviseQuestion, rowObservationFields } from '../src/model/question.js';

const scope = { account: '111122223333', region: 'ap-northeast-1' };
const clone = () => structuredClone(demoSnapshot);
const opQuestion = patch => ({ ...defaultQuestion(), kind: 'op', op: { ...defaultQuestion().op, ...patch } });

test('u113#14 P2-1: editing sample rows drops the per-row observations only', () => {
  const request = { operation: { evidence: { resultConfiguration: { id: 'kept', status: 'allow' } } },
    context: { attributes: { a: 'b' }, attachmentMatches: [{ id: 'kept' }], predicateResults: [{ id: 'old-row', sampleIndex: 0, status: 'allow' }] } };
  const question = opQuestion({ requestJson: JSON.stringify(request) });
  const edited = JSON.parse(dropObservations(question, rowObservationFields).op.requestJson);
  assert.deepEqual(edited, { operation: request.operation, context: { attributes: { a: 'b' }, attachmentMatches: [{ id: 'kept' }] } });
  // An unfinished draft remembers what to drop, and a later replacement adds to it.
  const draft = JSON.stringify(request).slice(0, -1);
  const marked = dropObservations(opQuestion({ requestJson: draft }), rowObservationFields);
  assert.deepEqual(marked.op.observationsDropped, rowObservationFields);
  const repaired = reviseQuestion(marked, { ...marked, op: { ...marked.op, requestJson: draft + '}' } });
  assert.deepEqual(JSON.parse(repaired.op.requestJson), edited);
  assert.deepEqual(dropObservations(marked).op.observationsDropped, observationFields);
});

test('u113#14 P2-2: the UDF slot owns the target; request JSON cannot reroute it through databaseId and name', () => {
  const snapshot = clone();
  snapshot.resources.push(
    { ...scope, id: 'selected-udf', name: 'selected_udf', type: 'udf', parentId: 'retail', governanceMode: 'LAKE_FORMATION' },
    { ...scope, id: 'different-udf', name: 'different_udf', type: 'udf', parentId: 'retail', governanceMode: 'NONE' },
    { ...scope, id: 'retail-link', name: 'retail_link', type: 'databaseLink', parentId: 'catalog', targetId: 'retail' },
  );
  assert.deepEqual(validateSnapshot(snapshot), []);
  const params = { engine: 'emrEc2', engineVersion: '8.2', mode: 'fta', executionPrincipalId: 'analyst', udfDeclared: true, udfApproved: true, udfArtifact: true };
  const question = operation => opQuestion({ type: 'EmrExecuteUdf', targetId: 'selected-udf', requestJson: JSON.stringify({ operation }) });
  const rerouted = buildRequest(question({ ...params, databaseId: 'retail-link', name: 'different_udf' }), snapshot).query;
  assert.deepEqual([Object.hasOwn(rerouted.operation, 'databaseId'), Object.hasOwn(rerouted.operation, 'name')], [false, false]);
  const [plain, attempted] = [buildRequest(question(params), snapshot).query, rerouted].map(query => simulate(snapshot, query).operation);
  assert.deepEqual([attempted.targetId, attempted.status], [plain.targetId, plain.status]);
  assert.equal(plain.targetId, 'selected-udf');
});

const rls = (predicate, samples) => {
  const snapshot = clone();
  snapshot.grants = snapshot.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
  snapshot.grants.push({ id: 'g-all', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
  snapshot.rlsPolicies.push({ ...scope, id: 'rls', name: 'Synthetic', catalogId: 'catalog', attachmentColumns: [], predicate, status: 'VALID' });
  snapshot.rlsAttachments.push({ ...scope, id: 'bind', policyId: 'rls', selector: { type: 'named', resourceId: 'orders' }, scope: { type: 'default' } });
  if (samples) snapshot.samples.orders = samples; else delete snapshot.samples.orders;
  assert.deepEqual(validateSnapshot(snapshot), []);
  return snapshot;
};
const idColumn = (snapshot, context) => {
  const rows = simulate(snapshot, { principalId: 'analyst', context }).resources.find(item => item.resource.id === 'orders').rows;
  return [rows.columns.id.rowRange, rows.samples.map(sample => sample.cells.id.status)];
};

test('u113#14 P3-2: a condition on a request-level fact the request lacks is undetermined with or without samples', () => {
  const sample = [{ id: '1', region: 'US', total: '2.00' }];
  const date = "CURRENT_DATE = DATE '2026-01-01'";
  const time = { requestTime: '2026-01-01T00:00:00Z' };
  assert.deepEqual(idColumn(rls(date)), ['uncertain', []], 'no samples, no request time');
  assert.deepEqual(idColumn(rls(date, sample)), ['uncertain', ['unknown']], 'a sample, no request time');
  assert.deepEqual(idColumn(rls(date, sample), time), ['known', ['allow']], 'with the request time');
  assert.deepEqual(idColumn(rls(date), time), ['known', []]);
  const attribute = 'region = ${context.iam.region}';
  const region = { attributes: { 'context.iam.region': 'US' } };
  assert.deepEqual(idColumn(rls(attribute)), ['uncertain', []], 'no samples, attribute not collected');
  assert.deepEqual(idColumn(rls(attribute, sample)), ['uncertain', ['unknown']]);
  assert.deepEqual(idColumn(rls(attribute, sample), region), ['known', ['allow']], 'with the attribute');
  assert.deepEqual(idColumn(rls(attribute), { attributes: { 'context.iam.region': null } }), ['known', []], 'known to be absent');
  assert.deepEqual(idColumn(rls("region = 'US'")), ['known', []], 'a plain column comparison');
});

test('u113#14 P3-1 / P3-4: new interface text exists in all three languages, and the guide names both IAM reasons', async () => {
  for (const code of ['app.op.sourceLimitedUncertain', 'app.op.sourceRowsUncertain', 'app.op.sourceIamUnregistered', 'app.op.sourceIamHybrid', 'app.op.sourceIam']) {
    for (const language of Object.keys(messages)) assert.ok(messages[language][code], `${language}: ${code}`);
  }
  assert.doesNotMatch(messages.en['app.op.sourceIam'], /hybrid/i, 'the shared text names only the path');
  const doc = await readFile(new URL('../docs/result-export.md', import.meta.url), 'utf8');
  assert.match(doc, /fact\.registrationUnregistered/);
  assert.match(doc, /fact\.registrationHybrid/);
  assert.match(doc, /CURRENT_DATE/);
});
