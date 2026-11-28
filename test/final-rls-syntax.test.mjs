import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSnapshot } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { parseSnapshot } from '../site/snapshot.mjs';
import { resourceArn } from '../site/iam.mjs';

function updatePolicy() {
  const snapshot = structuredClone(demoSnapshot);
  const principal = snapshot.principals[0];
  principal.admin = 'full';
  const table = snapshot.resources.find(item => item.id === 'orders');
  const database = snapshot.resources.find(item => item.id === table.parentId);
  const policy = {
    id: 'policy', name: 'policy', catalogId: 'catalog', attachmentColumns: [{ name: 'region', type: 'string' }],
    predicate: 'TRUE', status: 'VALID',
  };
  snapshot.rlsPolicies = [policy];
  snapshot.grants = [{
    id: 'select-all', principalId: principal.id, permissions: ['SELECT'], grantable: ['SELECT'],
    selector: { type: 'named', resourceId: table.id },
  }];
  snapshot.iam = [
    { id: 'update', principalId: principal.id, action: 'lakeformation:UpdateRLSPolicy', resource: '*', status: 'allow' },
    ...[snapshot.resources[0], database, table].map(item => ({
      id: 'ref-check:' + item.id, principalId: principal.id, action: 'glue:GetTable',
      resource: resourceArn(item, snapshot.resources), status: 'allow',
    })),
  ];
  const imported = parseSnapshot(JSON.stringify(snapshot));
  return predicate => simulate(imported, {
    principalId: principal.id,
    operation: { type: 'UpdateRLSPolicy', targetId: policy.id, referenceTableIds: [table.id], predicate },
  }).operation;
}

const result = updatePolicy();
for (const [predicate, expected] of [
  ['region IN (SELECT a.region FROM retail.orders a)', 'allow'],
  ['EXISTS (SELECT 1 FROM retail.orders a INNER JOIN retail.orders b ON a.id = b.id)', 'allow'],
  ["EXISTS (SELECT 1 FROM retail.orders a WHERE a.region IN ('US'))", 'allow'],
  ["SUBSTRING(UPPER(region) FROM 1 FOR 2) = 'US'", 'allow'],
  ['region IN (SELECT a.region, a.id FROM retail.orders a)', 'deny'],
  ['region IN (SELECT MAX(a.region) FROM retail.orders a)', 'deny'],
  ['region IN (SELECT MIN(a.region) FROM retail.orders a)', 'deny'],
  ['region IN (SELECT a.id FROM retail.orders a)', 'deny'],
  ['EXISTS (SELECT 1 FROM retail.orders a WHERE 123)', 'deny'],
  ['EXISTS (SELECT UPPER(123) FROM retail.orders a)', 'deny'],
  ["SUBSTRING(region, 0) = 'US'", 'deny'],
  ["SUBSTRING(region FROM 1 FOR -1) = 'US'", 'deny'],
  ['EXISTS (SELECT 1 FROM retail.orders a WHERE a.region IN (SELECT a.region FROM retail.orders a))', 'deny'],
  ['EXISTS (SELECT 1 FROM retail.orders a WHERE a.region IN (SELECT b.region FROM retail.orders b))', 'allow'],
  ["SUBSTRING(region, 1, 0) = ''", 'allow'],
  ["UPPER(TRIM(LEADING '0' FROM region)) = 'US'", 'allow'],
  ["TRIM(123 FROM region) = 'US'", 'deny'],
  ['region IN (SELECT missing.region FROM retail.orders a)', 'unknown'],
]) {
  test('RLS update validates ' + predicate, () => assert.equal(result(predicate).status, expected));
}
