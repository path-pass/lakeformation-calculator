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
  assert.throws(() => simulate(demoSnapshot, { principalId: 'missing' }), /主体/);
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
