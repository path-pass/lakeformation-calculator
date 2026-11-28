import assert from 'node:assert/strict';
import test from 'node:test';
import { demoSnapshot, demoQuery } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';
import { parseSnapshot, validateSnapshot } from '../site/snapshot.mjs';
import { resourceArn } from '../site/iam.mjs';
import { validatePredicate } from '../site/rows.mjs';
const named = resourceId => ({ type: 'named', resourceId });
const grant = (id, selector, permissions, extra = {}) => ({ id, principalId: 'analyst', selector, permissions, ...extra });
const parsed = snapshot => parseSnapshot(JSON.stringify(snapshot));
const lookup = (run, id = 'orders') => run.resources.find(item => item.resource.id === id);
const run = (snapshot, query = { principalId: 'analyst' }) => simulate(parsed(snapshot), query);

const west = 'us-west-2';

test('saved expressions inherit the same Catalog for grants and row attachments', () => {
  const s = structuredClone(demoSnapshot);
  const [catalog, db, table] = s.resources;
  s.resources.push({ ...catalog, id: 'other-catalog', name: 'other-catalog' },
    { ...db, id: 'other-db', parentId: 'other-catalog' },
    { ...table, id: 'other-table', parentId: 'other-db', catalogId: 'other-catalog' },
    { id: 'managed-expression', type: 'lfTagExpression', name: 'managed-expression', account: db.account, region: db.region,
      parentId: catalog.id, expression: { department: ['sales'] } });
  const expression = s.resources.at(-1);
  const selector = { type: 'tagPolicy', expressionId: expression.id };
  s.grants = [grant('tag-alter', selector, ['ALTER']), grant('read-original', named('orders'), ['SELECT']),
    grant('read-other', named('other-table'), ['SELECT'])];
  delete table.columns.at(-1).tags;
  delete s.resources.find(item => item.id === 'other-table').columns.at(-1).tags;
  s.samples['other-table'] = structuredClone(s.samples.orders);
  s.rlsPolicies = [{ id: 'policy', status: 'VALID', attachmentColumns: [{ name: 'region', type: 'string' }], predicate: "region = 'US'" }];
  s.rlsAttachments = [{ id: 'attach', policyId: 'policy', account: db.account, scope: { type: 'principal', id: 'analyst' }, selector }];
  const state = () => ['orders', 'other-table'].map(id => {
    const item = lookup(run(s), id);
    return [item.permissions.ALTER?.status ?? item.missing.status, item.rows.rls.status, item.rows.samples[1].cells.id.status];
  });
  expression.catalogId = catalog.id;
  const explicit = state();
  delete expression.catalogId;
  const inferred = state();
  assert.deepEqual(explicit, [['allow', 'active', 'deny'], ['deny', 'absent', 'allow']]);
  assert.deepEqual(inferred, explicit);
});

test('location completeness follows the parent Catalog', () => {
  const s = structuredClone(demoSnapshot);
  const table = s.resources.find(item => item.id === 'orders');
  delete table.registration;
  delete table.locationId;
  s.locations = [];
  s.completeness.locations = { catalog: 'complete' };
  const state = () => {
    return lookup(run(s, demoQuery)).hybrid.storage;
  };
  const explicit = state();
  delete table.catalogId;
  const inferred = state();
  assert.equal(explicit, 'iam');
  assert.equal(inferred, explicit);
});

test('explicit and automatic registration find resource locations', () => {
  const s = structuredClone(demoSnapshot);
  const table = s.resources.find(item => item.id === 'orders');
  delete table.registration;
  const location = { ...s.locations[0], type: 'location' };
  s.locations = [];
  s.resources.push(location);
  s.completeness.locations = 'complete';
  const explicit = lookup(run(s)).hybrid.storage;
  delete table.locationId;
  const inferred = lookup(run(s)).hybrid.storage;
  assert.equal(explicit, 'lf');
  assert.equal(inferred, 'lf');
});

test('folded LF-Tag collisions identify the second key', () => {
  const s = structuredClone(demoSnapshot);
  const table = s.resources.find(item => item.id === 'orders');
  delete table.columns.at(-1).tags;
  s.rlsPolicies = [{ id: 'policy', status: 'VALID', attachmentColumns: [{ name: 'region', type: 'string' }], predicate: "region = 'US'" }];
  const selector = { type: 'tagPolicy', catalogId: 'catalog', expression: { department: ['sales'] } };
  s.grants = [grant('tag-alter', selector, ['ALTER']), grant('read', named('orders'), ['SELECT'])];
  s.rlsAttachments = [{ id: 'attach', policyId: 'policy', account: table.account, scope: { type: 'principal', id: 'analyst' }, selector }];
  const state = () => {
    const item = lookup(run(s));
    return [item.permissions.ALTER?.status ?? item.missing.status, item.rows.rls.status, item.rows.samples[1].cells.id.status];
  };
  const single = state();
  selector.expression = { Department: ['hr'], department: ['sales'] };
  const errors = validateSnapshot(s);
  assert.deepEqual(single, ['allow', 'active', 'deny']);
  for (const path of ['grants[0].selector.expression.department', 'rlsAttachments[0].selector.expression.department']) {
    assert.ok(errors.some(issue => issue.params.path === path));
  }
});

test('governed UDF scopes omit unavailable RAM prerequisites', () => {
  const s = structuredClone(demoSnapshot);
  const table = s.resources.find(item => item.id === 'orders');
  s.resources.push({ id: 'function', type: 'udf', name: 'synthetic_function', account: table.account, region: table.region,
    parentId: table.parentId, catalogId: table.catalogId, governanceMode: 'LAKE_FORMATION' });
  s.principals[0].admin = 'full';
  s.iam.push({ id: 'iam-grant', principalId: 'analyst', action: 'lakeformation:GrantPermissions', resource: '*', status: 'allow' });
  const q = { principalId: 'analyst', operation: { type: 'GrantPermissions', producerVersion: 4, consumerVersion: 4, ramReady: true,
    grant: { id: 'proposed', recipientId: '222233334444', selector: named('function'), permissions: ['EXECUTE'],
      grantable: ['EXECUTE'], mechanism: 'ram' } } };
  const result = run(s, q);
  const grantable = lookup(result, 'function').permissions.EXECUTE.grantable;
  assert.equal(grantable.scopes[0].recipientScope.type, 'localOrEligibleExternal');
  assert.ok(!grantable.scopes[0].iamPrerequisites.some(check => check.action === 'ram:CreateResourceShare'));
  assert.equal(result.operation.status, 'deny');
});

test('Athena infers workgroup region and requires a readable regional link', () => {
  const snapshot = structuredClone(demoSnapshot);
  const query = structuredClone(demoQuery);
  assert.equal(run(snapshot,query).operation.status,'allow');
  const east = query.region;
  const workgroup = snapshot.iam.find(entry => entry.scope === 'startQuery');
  workgroup.resource = query.operation.workgroupArn = workgroup.resource.replace(east,west);
  snapshot.resources.push({ ...snapshot.resources[0], id: 'west-catalog', region: west });
  const westDefault = { ...snapshot.resources.find(item => item.id === 'default'), id: 'west-default', parentId: 'west-catalog', region: west };
  snapshot.resources.push(westDefault);
  snapshot.grants.push({ id: 'west-describe', principalId: 'analyst', permissions: ['DESCRIBE'], selector: { type:'named', resourceId:westDefault.id } });
  for (const item of [westDefault, snapshot.resources.find(item => item.id === westDefault.parentId)]) {
    snapshot.iam.push({ id: 'west-meta-' + item.id, principalId: 'analyst', action: 'glue:GetDatabase',
      resource: resourceArn(item, snapshot.resources), status: 'allow' });
  }
  query.operation.defaultDatabaseId = westDefault.id;
  assert.equal(run(snapshot,query).operation.status,'deny');
  delete query.region;
  const caller = snapshot.principals[0];
  // A same-account unregistered source never invokes the LF-managed default database path.
  const source = snapshot.resources.find(item => item.id === 'orders');
  source.registration = 'unregistered';
  source.storageEncrypted = false;
  source.bucketAccount = caller.account;
  delete source.locationId;
  snapshot.locations = [];
  delete query.operation.defaultDatabaseId;
  snapshot.iam.push({ id:'direct-s3', principalId:caller.id, action:'s3:GetObject',
    resource:'arn:aws:s3:::synthetic-retail/orders', scope:'sourceStorage', status:'allow' });
  const direct = run(snapshot,query).operation;
  assert.equal(direct.status, 'deny');
  for (const fields of [{ region: '' }, { rawTarget: { region: '' } }]) {
    assert.equal(run(snapshot, { ...query, operation: { ...query.operation, ...fields } }).operation.status, 'deny');
  }
  const explicit = run(snapshot,{...query, region:east}).operation;
  assert.equal(explicit.status, 'deny');
  const westLink = { id: 'west-link', type:'tableLink', name:source.name, account:caller.account, region:west,
    parentId:westDefault.id, targetId:source.id, encryption:{type:'none'} };
  snapshot.resources.push(westLink);
  snapshot.grants.push({id:'west-link-describe',principalId:caller.id,permissions:['DESCRIBE'],
    selector:{type:'named',resourceId:westLink.id}});
  for (const item of [westLink, westDefault, snapshot.resources.find(item => item.id === westDefault.parentId)]) {
    snapshot.iam.push({ id:'west-link-meta-' + item.id,principalId:caller.id,action:'glue:GetTable',
      resource:resourceArn(item,snapshot.resources), status:'allow' });
  }
  const withLink = run(snapshot, {...query, operation:{...query.operation,linkId:westLink.id}}).operation;
  assert.equal(withLink.status,'allow');
});

test('an explicit empty RLS predicate denies even with reference evidence', () => {
  const snapshot = structuredClone(demoSnapshot);
  const subject = snapshot.principals[0];
  subject.admin = 'full';
  const policy = {id:'p', name:'p', catalogId:'catalog', attachmentColumns:[], predicate:'TRUE', status:'VALID'};
  snapshot.rlsPolicies = [policy];
  snapshot.iam.push({ id:'update', principalId:subject.id, action:'lakeformation:UpdateRLSPolicy', resource:'*', status:'allow' });
  const query = {principalId:subject.id, operation:{type:'UpdateRLSPolicy',targetId:policy.id,predicate:''}};
  const empty = run(snapshot,query).operation.status;
  query.operation.referenceTableIds = ['orders'];
  const missingWithRefs = run(snapshot,query).operation;
  assert.equal(empty, 'deny');
  assert.equal(missingWithRefs.status, 'deny');
  query.operation.predicate = 'TRUE';
  delete query.operation.referenceTableIds;
  assert.equal(run(snapshot,query).operation.status,'allow');
});

test('IDs are unique across collections and raw policy operations reject mixed types', () => {
  const snapshot = structuredClone(demoSnapshot);
  const subject = snapshot.principals[0];
  const tableId = 'orders';
  const policyRecord = {id:tableId, name:'different-policy', catalogId:'catalog', attachmentColumns:[], predicate:'TRUE', status:'VALID'};
  snapshot.rlsPolicies = [policyRecord];
  snapshot.grants = [{id:'table-alter',principalId:subject.id,permissions:['ALTER'],selector:{type:'named',resourceId:tableId}}];
  snapshot.iam.push({ id:'update-collision', principalId:subject.id, action:'lakeformation:UpdateRLSPolicy', resource:'*', status:'allow' });
  assert.ok(validateSnapshot(snapshot).some(issue => issue.params.path === 'rlsPolicies[0].id'));
  const get = policy => simulate(snapshot,{principalId:subject.id,operation:{type:'UpdateRLSPolicy',targetId:policy.id,predicate:'FALSE'}}).operation;
  const colliding = get(policyRecord);
  assert.equal(colliding.status,'deny');
  assert.ok(!colliding.steps.flatMap(step => step.evidence).some(item => item.records.includes('table-alter')));
  policyRecord.id = 'different-policy';
  const unique = get(policyRecord);
  assert.equal(unique.status,'deny');
});

test('unsupported RLS subquery clauses deny while inner joins remain valid', () => {
  for (const fragment of ['FULL OUTER JOIN db.ref b ON b.id = a.id', 'FULL JOIN db.ref b ON b.id = a.id',
    'NATURAL JOIN db.ref b ON TRUE', 'GROUP BY a.id', 'ORDER BY a.id', 'HAVING TRUE', 'LIMIT 1', 'OFFSET 1']) {
    assert.equal(validatePredicate('EXISTS (SELECT 1 FROM db.ref a ' + fragment + ')', {}, { mode: 'RLS' }).status, 'deny', fragment);
  }
  assert.equal(validatePredicate('EXISTS (SELECT 1 FROM db.ref a INNER JOIN db.other b ON b.id = a.id)', {}, { mode: 'RLS' }).status, 'allow');
});

test('columns export only their explicit LF-Tag overrides', () => {
  const item = lookup(run(demoSnapshot));
  assert.deepEqual(Object.keys(item.columnLfTags), ['customer_email']);
  assert.deepEqual(Object.keys(item.columnLfTags.customer_email), ['department']);
  assert.deepEqual(item.lfTags.department.values, ['sales']);
});

test('unchecked subquery shapes cannot be authorized by reference evidence', () => {
  const validate = sql => validatePredicate('EXISTS (' + sql + ')', {}, { mode: 'RLS' }).status;
  assert.equal(validate('SELECT 1 FROM db.ref LEFT OUTER JOIN db.other b ON b.id = id'), 'allow');
  assert.equal(validate('SELECT * FROM db.ref RIGHT JOIN db.other b ON b.enabled'), 'allow');
  assert.equal(validate('SELECT MAX(a.id) FROM db.ref a'), 'allow');
  for (const sql of ['SELECT 1 FROM db.ref AS a unexpected tokens', 'SELECT 1 FROM db.ref WHERE', 'SELECT 1 FROM db.ref JOIN db.other',
    'SELECT MAX() FROM db.ref', 'SELECT CAST(123 invalid tokens) FROM db.ref']) {
    assert.equal(validate(sql), 'unknown', sql);
  }
  assert.equal(validate('SELECT SUM(a.total) FROM db.ref a'), 'deny');
});
