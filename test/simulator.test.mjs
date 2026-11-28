import test from 'node:test';
import assert from 'node:assert/strict';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { parseSnapshot } from '../site/snapshot.mjs';
import { simulate } from '../site/simulator.mjs';

test('the editable demo roundtrips and links SELECT and sample evidence to the current principal', () => {
  const demo = parseSnapshot(JSON.stringify(demoSnapshot));
  const query = { principalId: 'analyst', region: 'ap-northeast-1' };
  const result = simulate(demo, query);
  const orders = result.resources.find(item => item.resource.id === 'orders');
  assert.equal(orders.permissions.SELECT.status, 'allow');
  assert.equal(orders.rows.samples[0].cells.total.status, 'allow');
  assert.equal(orders.rows.samples[1].cells.total.status, 'deny');
  assert.equal(orders.rows.columns.customer_email.status, 'deny');
  assert.deepEqual(orders.lfTags.department, { values: ['sales'], resourceId: 'retail' });
  assert.deepEqual(orders.columnLfTags.customer_email.department, { values: ['restricted'], resourceId: 'orders', column: 'customer_email' });
  assert.ok(orders.permissions.SELECT.evidence.some(item => item.records.includes('g-orders-totals')));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(simulate(demo, query), result);
});

test('a missing principal is handled as a query error', () => {
  assert.throws(() => simulate(demoSnapshot, { principalId: 'missing' }), { code: 'input.principal' });
});

test('the same Athena query preserves LF grants after an IAM veto', () => {
  assert.equal(simulate(demoSnapshot, demoQuery).operation.status, 'allow');
  const snapshot = structuredClone(demoSnapshot);
  snapshot.iam.find(record => record.action === 'athena:StartQueryExecution').status = 'deny';
  const result = simulate(snapshot, demoQuery);
  assert.equal(result.operation.status, 'deny');
  assert.equal(result.operation.source.status, 'allow');
  assert.equal(result.resources.find(item => item.resource.id === 'orders').permissions.SELECT.status, 'allow');
});

test('request context cannot disable a DCF on a normal table', () => {
  const result = simulate(demoSnapshot, { principalId: 'analyst', context: { ignoreDcf: true } });
  const orders = result.resources.find(item => item.resource.id === 'orders');
  assert.equal(orders.rows.samples[1].cells.total.status, 'deny');
});

test('u106#5 P2-2 an S3 request stays uncertain when mandatory IAM is marked N/A', () => {
  const snapshot = structuredClone(demoSnapshot);
  snapshot.iam.push({ id: 's3-na', principalId: 'analyst', action: 's3:GetObject',
    resource: 'arn:aws:s3:::synthetic-retail/orders/key', scope: 'callerStorage', status: 'notApplicable' });
  const result = simulate(parseSnapshot(JSON.stringify(snapshot)), {
    principalId: 'analyst', operation: { type: 'S3GetObject', path: 's3://synthetic-retail/orders/key',
      encrypted: true, evidence: { 'callerStorage:kms': 'allow' } },
  });
  assert.equal(result.operation.status, 'unknown');
  assert.ok(result.operation.evidence.some(item => item.records.includes('s3-na')));
});

test('u106#7 P3-1 IAM evidence IDs distinguish each check and input record', () => {
  const result = simulate(demoSnapshot, demoQuery);
  const ids = result.operation.evidence
    .filter(item => item.records.some(id => id.startsWith('demo-iam-')))
    .map(item => [item.id, item.records.find(id => id.startsWith('demo-iam-'))]);
  assert.equal(new Set(ids.map(([, record]) => record)).size, 12);
  assert.equal(new Set(ids.map(([id]) => id)).size, 12);
  assert.deepEqual(simulate(demoSnapshot, demoQuery).operation.evidence, result.operation.evidence);
});

test('u106#6 P2-1 public simulation rejects oversized previews even without JSON import', () => {
  const snapshot = structuredClone(demoSnapshot);
  const orders = snapshot.resources.find(item => item.id === 'orders');
  orders.columns = Array.from({ length: 101 }, (_, index) => ({ name: 'c' + index, type: 'int' }));
  snapshot.samples.orders = Array.from({ length: 100 }, () => ({}));
  assert.throws(() => simulate(snapshot, { principalId: 'analyst' }), { code: 'input.budget.cells' });
});

test('u106#7 P3-1 one RLS attachment has distinct evidence for different matched tables', () => {
  const snapshot = structuredClone(demoSnapshot);
  snapshot.rlsPolicies.push({ id: 'policy', status: 'VALID', predicate: 'TRUE', attachmentColumns: [] });
  snapshot.rlsAttachments.push({ id: 'all', account: '111122223333', policyId: 'policy',
    selector: { type: 'allTables', databaseId: 'retail' }, scope: { type: 'default' } });
  const result = simulate(snapshot, { principalId: 'analyst' });
  const evidenceId = name => result.resources.find(item => item.resource.id === name).rows.rls.evidence
    .find(item => item.records.includes(name) && item.records.includes('all')).id;
  assert.notEqual(evidenceId('orders'), evidenceId('products'));
});
