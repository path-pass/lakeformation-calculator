import assert from 'node:assert/strict';
import test from 'node:test';
import { demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { parseSnapshot } from '../site/snapshot.mjs';

test('u106#29 P2-1: both grants and RLS check the saved expression account and Region', () => {
  const snapshot = structuredClone(demoSnapshot);
  const table = snapshot.resources.find(item => item.id === 'orders');
  delete table.columns.at(-1).tags;
  const selector = { type: 'tagPolicy', expressionId: 'regional-expression' };
  const expression = { id: selector.expressionId, account: table.account, region: table.region, expression: { department: ['sales'] } };
  snapshot.expressions = [expression];
  snapshot.grants = [
    { id: 'tag-alter', principalId: 'analyst', selector, permissions: ['ALTER'] },
    { id: 'read', principalId: 'analyst', selector: { type: 'named', resourceId: table.id }, permissions: ['SELECT'] },
  ];
  snapshot.rlsPolicies = [{ id: 'policy', status: 'VALID', attachmentColumns: [{ name: 'region', type: 'string' }], predicate: "region = 'US'" }];
  snapshot.rlsAttachments = [{ id: 'attach', policyId: 'policy', account: table.account, scope: { type: 'principal', id: 'analyst' }, selector }];
  const states = () => {
    const result = simulate(parseSnapshot(JSON.stringify(snapshot)), { principalId: 'analyst' });
    const entry = result.resources.find(item => item.resource.id === table.id);
    return [entry.permissions.ALTER?.status ?? entry.missing.status, entry.rows.rls.status, entry.rows.samples[1].cells.id.status];
  };
  assert.deepEqual(states(), ['allow', 'active', 'deny']);
  expression.region = 'us-west-2';
  assert.deepEqual(states(), ['deny', 'absent', 'allow']);
  expression.region = table.region;
  expression.account = '444455556666';
  assert.deepEqual(states(), ['deny', 'absent', 'allow']);
});
