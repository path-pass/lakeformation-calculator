// Structured fields the calculation adds for the interface (u113#9): the identity that reads a query's source
// table, each column's row range status, and the target a Resource Link resolves to. Existing outputs are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { linkTarget } from '../site/resource-facts.mjs';
import { validateSnapshot } from '../site/snapshot.mjs';

const scope = { account: '111122223333', region: 'ap-northeast-1' };
const clone = () => structuredClone(demoSnapshot);
const athena = (operation = {}, query = {}) => ({ ...demoQuery, ...query, operation: { ...demoQuery.operation, ...operation } });
const columnsOf = (result, id = 'orders') => result.resources.find(item => item.resource.id === id).rows.columns;

test('a query names the identity that reads its source table', () => {
  assert.deepEqual(simulate(clone(), athena()).operation.sourcePrincipal, { id: 'analyst' });
  const propagated = simulate(clone(), athena({ workgroupMode: 'iamPropagation', propagationPrincipalId: 'auditor' })).operation;
  assert.deepEqual(propagated.sourcePrincipal, { id: 'auditor' });

  // A grant to a group the caller belongs to still reads as the caller.
  const grouped = clone();
  grouped.principals.push({ ...scope, id: 'reporting-team', type: 'group' });
  grouped.principals.find(item => item.id === 'analyst').groups = ['reporting-team'];
  grouped.grants = grouped.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
  grouped.grants.push({ id: 'g-team', principalId: 'reporting-team', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
  assert.deepEqual(validateSnapshot(grouped), []);
  const operation = simulate(grouped, athena()).operation;
  assert.equal(operation.steps.find(step => step.id === 'source').status, 'allow');
  assert.ok(operation.steps.find(step => step.id === 'source').evidence.some(item => item.records?.includes('reporting-team')));
  assert.deepEqual(operation.sourcePrincipal, { id: 'analyst' });

  // Without an identity the field says so, with the reason.
  const glue = simulate(clone(), { ...demoQuery, operation: { type: 'GlueSparkSelect', targetId: 'orders' } }).operation;
  assert.equal(glue.sourcePrincipal.id, null);
  assert.deepEqual([glue.sourcePrincipal.reason.code, glue.sourcePrincipal.reason.params], ['operation.sourcePrincipalUnresolved', { field: 'executionPrincipalId' }]);
  const missing = simulate(clone(), athena({ workgroupMode: 'identityCenter', propagationPrincipalId: 'nobody' })).operation;
  assert.deepEqual([missing.sourcePrincipal.id, missing.sourcePrincipal.reason.params.field], [null, 'propagationPrincipalId']);
  // Other operations do not get the field.
  assert.equal(Object.hasOwn(simulate(clone(), { ...demoQuery, operation: { type: 'GetTable', targetId: 'orders' } }).operation, 'sourcePrincipal'), false);
});

test('each column says whether its visible rows are known, counting only paths that take effect', () => {
  const complete = columnsOf(simulate(clone(), demoQuery));
  assert.deepEqual(Object.values(complete).map(column => column.rowRange), ['known', 'known', 'known', 'known']);

  // A revoked grant with an undetermined condition leaves the range exactly as before and known.
  const revoked = clone();
  revoked.grants.push({ id: 'g-revoked', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'],
    columns: { include: ['total'] }, condition: { status: 'unknown' }, revoked: true });
  const withRevoked = simulate(revoked, demoQuery);
  const total = columnsOf(withRevoked).total;
  assert.deepEqual([total.status, total.predicate, total.rowRange], ['allow', "region = 'US'", 'known']);
  assert.ok(total.evidence.some(item => item.records?.includes('g-revoked')), 'the revoked path is still part of the evidence');
  const before = simulate(clone(), demoQuery).resources.find(item => item.resource.id === 'orders').rows.samples;
  assert.deepEqual(withRevoked.resources.find(item => item.resource.id === 'orders').rows.samples.map(row => row.cells.total.status),
    before.map(row => row.cells.total.status));

  // Grants collected only in part: the unknown path survives next to the filtered one.
  const partial = clone();
  partial.completeness.grants = 'partial';
  const uncertain = columnsOf(simulate(partial, demoQuery));
  assert.deepEqual([uncertain.total.predicate, uncertain.total.rowRange], ["(region = 'US') OR (?)", 'uncertain']);
  assert.deepEqual([uncertain.id.predicate, uncertain.id.rowRange], ['TRUE', 'known']);
  assert.deepEqual([uncertain.customer_email.status, uncertain.customer_email.rowRange], ['unknown', 'uncertain']);

  // A literal question mark is an ordinary value.
  const literal = clone();
  literal.filters = [{ ...literal.filters[0], predicate: "region = '?'" }];
  assert.equal(columnsOf(simulate(literal, demoQuery)).total.rowRange, 'known');
});

test('a Resource Link resolves to the resource the calculation follows', () => {
  const snapshot = clone();
  snapshot.resources.push(
    { ...scope, id: 'orders-link', name: 'orders_link', type: 'tableLink', parentId: 'default', targetId: 'orders' },
    { ...scope, id: 'link-to-link', name: 'link_to_link', type: 'tableLink', parentId: 'default', targetId: 'orders-link' },
    { ...scope, id: 'dangling', name: 'dangling', type: 'tableLink', parentId: 'default', targetId: 'gone' },
  );
  assert.equal(linkTarget(snapshot, snapshot.resources.find(item => item.id === 'orders-link'))?.id, 'orders');
  assert.equal(linkTarget(snapshot, snapshot.resources.find(item => item.id === 'link-to-link')), undefined);
  assert.equal(linkTarget(snapshot, snapshot.resources.find(item => item.id === 'dangling')), undefined);
  const deleted = structuredClone(snapshot);
  deleted.resources.find(item => item.id === 'orders').deleted = true;
  assert.equal(linkTarget(deleted, deleted.resources.find(item => item.id === 'orders-link')), undefined);
  // Same target as the query the calculation runs through the link.
  assert.equal(simulate(snapshot, athena({ targetId: 'orders-link' })).operation.targetId, 'orders');
  assert.deepEqual(simulate(snapshot, athena({ targetId: 'orders-link', columns: ['customer_email'] })).operation.steps.find(step => step.id === 'source').status, 'deny');
});

const rlsScenario = (policy, samples) => {
  const snapshot = clone();
  snapshot.grants = snapshot.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
  snapshot.grants.push({ id: 'g-all', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
  snapshot.rlsPolicies.push({ ...scope, id: 'rls', name: 'Synthetic', catalogId: 'catalog', attachmentColumns: [], ...policy });
  snapshot.rlsAttachments.push({ ...scope, id: 'bind', policyId: 'rls', selector: { type: 'named', resourceId: 'orders' }, scope: { type: 'default' } });
  if (samples) snapshot.samples.orders = samples; else delete snapshot.samples.orders;
  assert.deepEqual(validateSnapshot(snapshot), []);
  return snapshot;
};

test('u113#10 P3-1 / #12 P2-1: rows that need an observation, or a policy whose status is missing, are undetermined', () => {
  // A subquery is evaluated only from request observations, so without samples its range is not known.
  const subquery = 'EXISTS (SELECT 1 FROM retail.products)';
  const withSubquery = columnsOf(simulate(rlsScenario({ predicate: subquery, referenceTableIds: ['products'], status: 'VALID' }), demoQuery));
  assert.deepEqual([withSubquery.id.status, withSubquery.id.predicate, withSubquery.id.rowRange], ['allow', subquery, 'uncertain']);
  // A plain column comparison is known from the scenario.
  const plain = columnsOf(simulate(rlsScenario({ predicate: "region = 'US'", status: 'VALID' }), demoQuery));
  assert.deepEqual([plain.id.predicate, plain.id.rowRange], ["region = 'US'", 'known']);
  // TRUE with a known policy status is the whole table; with the status missing the same text is undetermined.
  const valid = columnsOf(simulate(rlsScenario({ predicate: 'TRUE', status: 'VALID' }), demoQuery));
  const missing = columnsOf(simulate(rlsScenario({ predicate: 'TRUE' }), demoQuery));
  assert.deepEqual([valid.id.predicate, valid.id.rowRange], ['TRUE', 'known']);
  assert.deepEqual([missing.id.status, missing.id.predicate, missing.id.rowRange], ['allow', 'TRUE', 'uncertain']);
});

test('u113#10 P2-3: a query says whether its source table was checked through Lake Formation or IAM', () => {
  assert.equal(simulate(clone(), athena()).operation.sourceAccess, 'lakeFormation');
  const hybrid = clone();
  Object.assign(hybrid.resources.find(item => item.id === 'orders'), { registration: 'hybrid', iamAllowedPrincipals: true, storageEncrypted: false, bucketAccount: scope.account });
  hybrid.locations[0].mode = 'hybrid';
  hybrid.grants = hybrid.grants.filter(item => !['g-orders-id', 'g-orders-totals'].includes(item.id));
  hybrid.iam.push({ id: 'read-orders-iam', principalId: 'analyst', action: 's3:GetObject', scope: 'sourceStorage', resource: 'arn:aws:s3:::synthetic-retail/orders/file', status: 'allow' });
  assert.deepEqual(validateSnapshot(hybrid), []);
  const operation = simulate(hybrid, athena({ columns: ['id'], sourcePath: 's3://synthetic-retail/orders/file' })).operation;
  assert.deepEqual([operation.status, operation.steps.find(step => step.id === 'source').status, operation.sourceAccess], ['allow', 'allow', 'iam']);
  // No resolved table, no access path.
  const dangling = clone();
  dangling.resources.push({ ...scope, id: 'dangling', name: 'dangling_orders', type: 'tableLink', parentId: 'default', targetId: 'missing-orders', targetStatus: 'missing' });
  const unresolved = simulate(dangling, athena({ targetId: 'dangling' })).operation;
  assert.deepEqual([unresolved.sourcePrincipal.id, Object.hasOwn(unresolved, 'targetId'), Object.hasOwn(unresolved, 'sourceAccess')], ['analyst', false, false]);
});
