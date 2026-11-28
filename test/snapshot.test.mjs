import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSnapshot, validateSnapshot } from '../site/snapshot.mjs';

import { DiagnosticError } from "../site/diagnostics.mjs";
import { formatMessage } from "../site/i18n.mjs";

const describe = issues => issues.map(issue => formatMessage("zh-CN", issue)).join("\n");
function assertDiagnostic(run, expected) {
  assert.throws(run, error => {
    assert.ok(error instanceof DiagnosticError);
    assert.match(describe(error.issues), expected);
    return true;
  });
}

const valid = {
  schemaVersion: 1,
  resources: [
    { id: 'c', account: 'A', region: 'us-east-1', name: 'Catalog', type: 'catalog' },
    { id: 'd', account: 'A', region: 'us-east-1', name: 'retail', type: 'database', parentId: 'c' },
    { id: 'l', account: 'A', region: 'us-east-1', name: 'orders', type: 'tableLink', parentId: 'd', targetStatus: 'missing', rawTarget: { name: 'orders' } },
  ],
  principals: [{ id: 'p', account: 'A', type: 'iamUser', name: '<script>user</script>' }],
  grants: [{ id: 'g', principalId: 'p', selector: { type: 'named', resourceId: 'old-object' }, permissions: ['SELECT'] }],
};
test('snapshot roundtrip preserves ID references, literal text and dangling links', () => {
  assert.deepEqual(parseSnapshot(JSON.stringify(valid)), valid);
});
test('snapshot validation pinpoints invalid references, repeated IDs and type errors', () => {
  const invalid = structuredClone(valid);
  invalid.resources[0].parentId = 'd';
  invalid.resources[1].id = 'c';
  invalid.grants[0].permissions = 'SELECT';
  const errors = validateSnapshot(invalid);
  assert.ok(errors.some(e => e.params.path.includes('resources[1].id')));
  assert.ok(errors.some(e => e.params.path.includes('resources[0].parentId')));
  assert.ok(errors.some(e => e.params.path.includes('grants[0].permissions')));
});
test('invalid JSON, excessive depth and expressions report errors', () => {
  assertDiagnostic(() => parseSnapshot('{'), /JSON/);
  const deep = JSON.stringify(valid).slice(0, -1) + ',"data":' + '['.repeat(45) + '0' + ']'.repeat(45) + '}';
  assertDiagnostic(() => parseSnapshot(deep), /嵌套/);
  assertDiagnostic(() => parseSnapshot(JSON.stringify(valid).slice(0, -1) + ',"samples":{"x":[{"amount":1e999}]}}'), /amount.*有限/);
  assertDiagnostic(() => parseSnapshot(JSON.stringify({ ...valid, filters: [{ id: 'filter', tableId: 'l', predicate: 'x'.repeat(5000) }] })), /filters\[0\].predicate/);
});

test('an invalid location schema is rejected before it can replace the working snapshot', () => {
  const invalid = { ...valid, locations: [{ id: 'bad', columns: 'incorrect' }] };
  assertDiagnostic(() => parseSnapshot(JSON.stringify(invalid)), /locations\[0\].columns/);
});

test('u106#7 P2-7 invalid LF-Tag assignments identify the resource or column field', () => {
  const snapshot = structuredClone(valid);
  snapshot.resources[1].tags = { department: 42 };
  snapshot.resources[2].columns = [{ name: 'id', type: 'int', tags: { level: [false] } }];
  assert.match(describe(validateSnapshot(snapshot)), /resources\[1\]\.tags\.department/);
  assert.match(describe(validateSnapshot(snapshot)), /resources\[2\]\.columns\[0\]\.tags\.level/);
  snapshot.resources[1].tags = { department: 'sales' };
  snapshot.resources[2].columns[0].tags = { level: ['low', 'normal'] };
  assert.deepEqual(parseSnapshot(JSON.stringify(snapshot)), snapshot);
});

test('u106#6 P2-4 every saved LF-Tag expression shape validates its nonempty body', () => {
  for (const field of ['expression', 'tags', 'body']) {
    const snapshot = { ...valid, expressions: [{ id: 'saved', [field]: {} }] };
    assertDiagnostic(() => parseSnapshot(JSON.stringify(snapshot)), new RegExp('expressions\\[0\\]\\.' + field));
    assertDiagnostic(() => parseSnapshot(JSON.stringify({
      ...valid, resources: [...valid.resources, { ...valid.resources[0], id: 'expression', type: 'lfTagExpression', [field]: {} }],
    })), new RegExp('resources\\[3\\]\\.' + field));
    snapshot.expressions[0][field] = { department: ['sales'] };
    assert.deepEqual(parseSnapshot(JSON.stringify(snapshot)), snapshot);
  }
});

test('u106#5 P2-1 explicitly scoped shares must declare resource IDs as strings', () => {
  assertDiagnostic(() => parseSnapshot(JSON.stringify({ ...valid, shares: [{ id: 's', resourceIds: 'other' }] })),
    /shares\[0\]\.resourceIds/);
  assert.doesNotThrow(() => parseSnapshot(JSON.stringify({ ...valid, shares: [{ id: 's', resourceIds: [] }] })));
});

test('u106#6 P2-3 Glue type bounds apply to Catalog and RLS attachment columns', () => {
  const deep = 'array<'.repeat(17) + 'int' + '>'.repeat(17);
  const snapshot = structuredClone(valid);
  snapshot.resources[2].columns = [{ name: 'id', type: deep }];
  snapshot.rlsPolicies = [{ id: 'policy', attachmentColumns: [{ name: 'id', type: 'a'.repeat(513) }] }];
  assert.match(describe(validateSnapshot(snapshot)), /resources\[2\]\.columns\[0\]\.type/);
  assert.match(describe(validateSnapshot(snapshot)), /rlsPolicies\[0\]\.attachmentColumns\[0\]\.type/);
  snapshot.resources[2].columns[0].type = 'array<array<int>>';
  snapshot.rlsPolicies[0].attachmentColumns[0].type = 'array<int>';
  assert.deepEqual(parseSnapshot(JSON.stringify(snapshot)), snapshot);
});

test('u106#6 P2-2 limits explicit comparison fields and preserves long uninterpreted parameters', () => {
  const snapshot = structuredClone(valid);
  snapshot.resources[2].parameters = { 'avro.schema.literal': 'x'.repeat(4200) };
  assert.deepEqual(parseSnapshot(JSON.stringify(snapshot)), snapshot);
  snapshot.resources[2].location = 's3://bucket/' + 'x'.repeat(4096);
  snapshot.iam = [{ id: 'iam', principalId: 'p', action: 's3:GetObject', resource: '*',
    policies: { identity: [{ Effect: 'Allow', Action: '*', Resource: 'x'.repeat(4097) }] } }];
  snapshot.samples = { l: [{ id: 'x'.repeat(4097) }] };
  const errors = describe(validateSnapshot(snapshot));
  assert.match(errors, /resources\[2\]\.location/);
  assert.match(errors, /iam\[0\]\.policies\.identity\[0\]\.Resource/);
  assert.match(errors, /samples\.l\[0\]\.id/);
});

function sampleSnapshot(columns, rows, grants = []) {
  return {
    ...valid,
    resources: [...valid.resources, {
      ...valid.resources[2], id: 't', type: 'table',
      columns: Array.from({ length: columns }, (_, index) => ({ name: 'c' + index, type: 'int' })),
    }],
    grants,
    samples: { t: Array.from({ length: rows }, () => ({})) },
  };
}

test('u106#5 P3-2 / u106#6 P2-1 bounds total preview cells across resources', () => {
  const baseline = sampleSnapshot(100, 100);
  assert.equal(parseSnapshot(JSON.stringify(baseline)).samples.t.length, 100);
  const excess = sampleSnapshot(100, 101);
  assertDiagnostic(() => parseSnapshot(JSON.stringify(excess)), /样本单元格.*10000/);
});

test('u106#6 P2-1 bounds row work multiplied by possible grants and total authorization paths', () => {
  const forTable = Array.from({ length: 21 }, (_, index) => ({
    id: 'grant-' + index, principalId: 'p', permissions: ['SELECT'], selector: { type: 'named', resourceId: 't' },
  }));
  assertDiagnostic(() => parseSnapshot(JSON.stringify(sampleSnapshot(50, 50, forTable))), /样本.*授权路径/);
  const broad = {
    ...valid,
    resources: [...valid.resources, ...Array.from({ length: 60 }, (_, index) =>
      ({ ...valid.resources[2], type: 'table', id: 'table-' + index }))],
    grants: Array.from({ length: 60 }, (_, index) => ({
      id: 'grant-' + index, principalId: 'p', permissions: ['ALL'], selector: { type: 'allTables', databaseId: 'd' },
    })),
  };
  assertDiagnostic(() => parseSnapshot(JSON.stringify(broad)), /授权路径.*12000/);
});

test('u106#6 P2-1 locations cannot introduce synthetic sample schemas', () => {
  const snapshot = { ...valid, locations: [{ id: 'synthetic', columns: [{ name: 'id', type: 'int' }] }] };
  assertDiagnostic(() => parseSnapshot(JSON.stringify(snapshot)), /locations\[0\]\.columns/);
});

test('u106#6 P2-1 deep authorization chains are rejected before calculation', () => {
  const grants = Array.from({ length: 33 }, (_, index) => ({
    id: 'chain-' + index, ...(index ? { upstreamId: 'chain-' + (index - 1) } : {}),
    principalId: 'p', permissions: ['SELECT'], selector: { type: 'named', resourceId: 't' },
  }));
  assertDiagnostic(() => parseSnapshot(JSON.stringify(sampleSnapshot(1, 0, grants))), /授权链.*32/);
  assert.doesNotThrow(() => parseSnapshot(JSON.stringify(sampleSnapshot(1, 0, grants.slice(1)))));
});

test('u106#6 P2-1 imported IAM evidence reasons are renderable text', () => {
  const iam = [{ id: 'iam', principalId: 'p', action: 's3:GetObject', resource: '*',
    status: 'allow', reason: { toString: [] } }];
  assertDiagnostic(() => parseSnapshot(JSON.stringify({ ...valid, iam })), /iam\[0\]\.reason/);
  iam[0].reason = '合成授权记录';
  assert.doesNotThrow(() => parseSnapshot(JSON.stringify({ ...valid, iam })));
});

test('u106#6 P2-1 malformed link and registration IDs cannot reach rendered evidence', () => {
  const snapshot = structuredClone(valid);
  snapshot.resources[2].targetId = { toString: [] };
  snapshot.resources[2].locationId = { toString: [] };
  const errors = describe(validateSnapshot(snapshot));
  assert.match(errors, /resources\[2\]\.targetId/);
  assert.match(errors, /resources\[2\]\.locationId/);
});
