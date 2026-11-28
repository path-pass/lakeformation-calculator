import assert from 'node:assert/strict';
import test from 'node:test';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { formatMessage, languages } from '../site/i18n.mjs';
import { simulate } from '../site/simulator.mjs';
import { parseSnapshot } from '../site/snapshot.mjs';

const named = resourceId => ({ type: 'named', resourceId });
const imports = snapshot => parseSnapshot(JSON.stringify(snapshot));
const query = { principalId: 'analyst' };
const resource = (result, id = 'orders') => result.resources.find(item => item.resource.id === id);
const grants = (id, selector, permissions, extra = {}) => ({ id, principalId: 'analyst', selector, permissions, ...extra });

function rlsSnapshot() {
  const snapshot = structuredClone(demoSnapshot);
  snapshot.grants = [grants('read', named('orders'), ['SELECT'])];
  snapshot.rlsPolicies = [{ id: 'us-policy', status: 'VALID', attachmentColumns: [{ name: 'region', type: 'string' }], predicate: "region = 'US'" }];
  snapshot.rlsAttachments = [{ id: 'us-attachment', policyId: 'us-policy', account: snapshot.principals[0].account,
    scope: { type: 'principal', id: 'analyst' }, selector: named('orders') }];
  return snapshot;
}

test('u106#20 P2-2 / #22 P2-1: Catalog follows the parent chain for import, LF-TBAC and RLS', () => {
  const snapshot = rlsSnapshot();
  const selector = { type: 'tagPolicy', catalogId: 'catalog', expression: { department: ['sales'] } };
  snapshot.rlsAttachments[0].selector = selector;
  snapshot.grants = [grants('tag', selector, ['SELECT'])];
  const table = snapshot.resources.find(item => item.id === 'orders');
  const catalog = snapshot.resources.find(item => item.id === 'catalog');
  const get = () => resource(simulate(imports(snapshot), query));
  assert.equal(get().rows.samples[1].cells.id.status, 'deny');
  delete table.catalogId;
  assert.equal(get().permissions.SELECT.status, 'allow');
  assert.equal(get().rows.rls.status, 'active');
  assert.equal(get().rows.samples[1].cells.id.status, 'deny');
  snapshot.resources.push({ ...catalog, id: 'other-catalog', parentId: catalog.id });
  table.catalogId = 'other-catalog';
  assert.throws(() => imports(snapshot), error => error.issues.some(item => item.code === 'input.field.catalogConflict'
    && item.params.path === `resources[${snapshot.resources.indexOf(table)}].catalogId`));
  table.catalogId = catalog.id;
  delete snapshot.resources.find(item => item.id === table.parentId).parentId;
  const operation = { type: 'GetTable', targetId: table.id, databaseId: table.parentId, catalogId: catalog.id };
  const resolved = simulate(imports(snapshot), { ...query, operation });
  assert.equal(resolved.operation.status, 'allow');
  assert.equal(resource(resolved).rows.samples[1].cells.id.status, 'deny');
});

test('u106#20 P2-1: imported RLS policy records cannot declare a foreign parent for their Catalog', () => {
  const snapshot = rlsSnapshot();
  const catalog = snapshot.resources[0];
  const foreign = { ...catalog, id: 'foreign', account: '444455556666' };
  snapshot.resources.push(foreign);
  snapshot.principals.push({ id: 'foreign-admin', type: 'iamRole', account: foreign.account, admin: 'full' });
  snapshot.iam.push({ id: 'iam-foreign-update', principalId: 'foreign-admin', action: 'lakeformation:UpdateRLSPolicy', resource: '*', status: 'allow' });
  const policy = snapshot.rlsPolicies[0];
  Object.assign(policy, { catalogId: catalog.id, parentId: foreign.id });
  const attempt = simulate(snapshot, { principalId: 'foreign-admin', operation: {
    type: 'UpdateRLSPolicy', targetId: policy.id, catalogId: foreign.id, predicate: 'TRUE',
  }});
  assert.equal(attempt.operation.status, 'deny');
  assert.throws(() => imports(snapshot), error => error.issues.some(issue => issue.code === 'input.field.catalogConflict'
    && issue.params.path === 'rlsPolicies[0].catalogId'));
});

test('u106#21 P2-3: only a saved expression can resolve an LF-Tag expression ID', () => {
  const snapshot = rlsSnapshot();
  const selector = { type: 'tagPolicy', catalogId: 'catalog', expressionId: 'retail' };
  const tags = { department: ['sales'] };
  snapshot.resources.find(item => item.id === 'retail').tags = tags;
  delete snapshot.resources.find(item => item.id === 'orders').columns.at(-1).tags;
  snapshot.grants.push(grants('tag', selector, ['ALTER']));
  snapshot.rlsAttachments[0].selector = selector;
  const mismatch = resource(simulate(imports(snapshot), query));
  assert.equal(mismatch.permissions.ALTER.status, 'unknown');
  assert.equal(mismatch.rows.samples[0].cells.id.status, 'unknown');
  snapshot.resources.push({ ...snapshot.resources.find(item => item.id === 'retail'), id: 'valid-expression',
    type: 'lfTagExpression', tags });
  selector.expressionId = 'valid-expression';
  const matched = resource(simulate(imports(snapshot), query));
  assert.equal(matched.permissions.ALTER.status, 'allow');
  assert.equal(matched.rows.samples[0].cells.id.status, 'allow');
  assert.equal(matched.rows.samples[1].cells.id.status, 'deny');
});

test('u106#22 P2-2: location inheritance and registration agree on prefixes and account scope', () => {
  const snapshot = structuredClone(demoSnapshot);
  const table = snapshot.resources.find(item => item.id === 'orders');
  delete table.registration;
  snapshot.completeness.locations = 'complete';
  const location = snapshot.locations[0];
  snapshot.locations.push({ ...location, id: 'child-location', prefix: table.location });
  snapshot.grants.push(grants('location-grant', named(location.id), ['DATA_LOCATION_ACCESS']));
  const run = () => simulate(imports(snapshot), demoQuery);
  assert.equal(resource(run(), 'child-location').permissions.DATA_LOCATION_ACCESS.status, 'allow');
  assert.equal(resource(run()).hybrid.storage, 'lf');
  location.locationUri = 's3://unrelated/prefix';
  assert.throws(() => imports(snapshot), error => error.issues.some(item => item.code === 'input.field.locationPrefixConflict'
    && item.params.path === 'locations[0].locationUri'));
  delete location.locationUri;
  snapshot.locations.pop();
  location.account = '444455556666';
  assert.equal(resource(run()).hybrid.storage, 'unknown');
  assert.ok(resource(run()).hybrid.evidence.some(item => item.kind === 'inputConflict'));
  delete table.locationId;
  assert.equal(resource(run()).hybrid.storage, 'iam');
  location.bucketAccount = location.account;
  location.registrationCatalogId = table.registrationCatalogId = 'external-registration';
  assert.equal(resource(run()).hybrid.storage, 'lf');
  table.locationId = location.id;
  assert.equal(resource(run()).hybrid.storage, 'lf');
});

test('u106#22 P2-3: a non-string request tag cannot match ABAC or expand RLS rows', () => {
  const snapshot = rlsSnapshot();
  const condition = { tags: { department: ['sales'] } };
  snapshot.rlsAttachments[0].condition = condition;
  snapshot.grants.push(grants('conditional', named('orders'), ['ALTER'], { condition }));
  snapshot.rlsPolicies.push({ ...snapshot.rlsPolicies[0], id: 'jp-policy', predicate: "region = 'JP'" });
  snapshot.rlsAttachments.push({ ...snapshot.rlsAttachments[0], id: 'jp-attachment', policyId: 'jp-policy',
    scope: { type: 'default' }, condition: undefined });
  const run = value => {
    const result = resource(simulate(imports(snapshot), { ...query, context: { attributes: { 'context.iam.department': value } } }));
    return [result.permissions.ALTER.status, ...result.rows.samples.map(sample => sample.cells.id.status)];
  };
  assert.deepEqual(run('sales'), ['allow', 'allow', 'allow']);
  assert.deepEqual(run('hr'), ['deny', 'deny', 'allow']);
  assert.deepEqual(run(['sales']), ['deny', 'deny', 'allow']);
});

test('u106#22 P2-4: exported database DROP and DESCRIBE recipient scopes match proposed sharing', () => {
  const snapshot = structuredClone(demoSnapshot);
  snapshot.principals[0].admin = 'full';
  snapshot.iam.push({ id: 'iam-grant', principalId: 'analyst', action: 'lakeformation:GrantPermissions', resource: '*', status: 'allow' });
  const run = action => simulate(imports(snapshot), { ...query, operation: { type: 'GrantPermissions', producerVersion: 4,
    consumerVersion: 4, ramReady: true, grant: { id: 'proposed', recipientId: '222233334444', selector: named('retail'),
      permissions: [action], grantable: [action] } } });
  const drop = run('DROP');
  const describe = run('DESCRIBE');
  assert.equal(drop.operation.status, 'deny');
  assert.equal(describe.operation.status, 'allow');
  const permissions = resource(drop, 'retail').permissions;
  assert.equal(permissions.DROP.grantable.scopes[0].recipientScope.type, 'sameAccount');
  assert.equal(permissions.DESCRIBE.grantable.scopes[0].recipientScope.type, 'localOrEligibleExternal');
});

test('u106#22 P3-1: row evidence identifies the matching filter and sample consistently', () => {
  const snapshot = rlsSnapshot();
  snapshot.rlsAttachments = [];
  snapshot.filters = ['US', 'JP'].map(value => ({ id: `filter-${value}`, tableId: 'orders', columns: { include: ['id'] },
    predicate: `region = '${value}'` }));
  snapshot.grants = snapshot.filters.map(filter => grants('g-' + filter.id, named('orders'), ['SELECT'], { filterId: filter.id }));
  const evidence = () => resource(simulate(imports(snapshot), query)).rows.samples.map(sample => {
    assert.equal(sample.cells.id.status, 'allow');
    return sample.cells.id.evidence.find(item => item.code === 'row.sampleAllowed');
  });
  const [us, jp] = evidence();
  assert.notEqual(us.id, jp.id);
  assert.ok(us.records.includes('filter-US'));
  assert.ok(jp.records.includes('filter-JP'));
  assert.deepEqual(evidence(), [us, jp]);
  snapshot.samples.orders[1].region = 'US';
  const [first, second] = evidence();
  assert.notEqual(first.id, second.id);
  assert.ok(second.records.includes('filter-US'));
});

test('u106#22 P3-1: late-bound RLS schema is reported as missing evidence', () => {
  const snapshot = rlsSnapshot();
  snapshot.rlsAttachments[0].selector = { type: 'allTables', databaseId: 'retail' };
  delete snapshot.rlsPolicies[0].attachmentColumns;
  const rows = resource(simulate(imports(snapshot), query)).rows;
  assert.equal(rows.samples[0].cells.id.status, 'unknown');
  assert.equal(rows.rls.evidence.find(item => item.code === 'row.attachmentSchemaMissing').kind, 'missingEvidence');
});

test('u106#22 P3-2: JSON syntax diagnostics show the line and column in all languages', () => {
  assert.throws(() => parseSnapshot('{\n  "schemaVersion": 1\n  "resources": []\n}'), error => {
    assert.deepEqual(error.issues, [{ code: 'input.jsonSyntaxAt', params: { line: 3, column: 3 } }]);
    for (const { code } of languages) assert.equal((formatMessage(code, error.issues[0]).match(/3/g) ?? []).length, 2);
    return true;
  });
});
