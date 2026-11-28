import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSnapshot, validateSnapshot } from '../site/snapshot.mjs';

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
  assert.ok(errors.some(e => e.includes('resources[1].id')));
  assert.ok(errors.some(e => e.includes('resources[0].parentId')));
  assert.ok(errors.some(e => e.includes('grants[0].permissions')));
});
test('invalid JSON, excessive depth and expressions report errors', () => {
  assert.throws(() => parseSnapshot('{'), /JSON/);
  const deep = JSON.stringify(valid).slice(0, -1) + ',"data":' + '['.repeat(45) + '0' + ']'.repeat(45) + '}';
  assert.throws(() => parseSnapshot(deep), /嵌套/);
  assert.throws(() => parseSnapshot(JSON.stringify(valid).slice(0, -1) + ',"samples":{"x":[{"amount":1e999}]}}'), /amount.*有限/);
  assert.throws(() => parseSnapshot(JSON.stringify({ ...valid, filters: [{ id: 'filter', tableId: 'l', predicate: 'x'.repeat(5000) }] })), /filters\[0\].predicate/);
});

test('an invalid location schema is rejected before it can replace the working snapshot', () => {
  const invalid = { ...valid, locations: [{ id: 'bad', columns: 'incorrect' }] };
  assert.throws(() => parseSnapshot(JSON.stringify(invalid)), /locations\[0\].columns/);
});
