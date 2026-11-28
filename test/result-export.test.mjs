import assert from 'node:assert/strict';
import test from 'node:test';

const exportBlob = async result => (await import('../site/result-export.mjs')).resultBlob(result);

test('u106#25 P2-1: the result download stores each shared object once and points to its original value', async () => {
  const shared = { marker: 'only-one-copy', value: 42 };
  const blob = await exportBlob({ 'test/~ evidence': [shared], repeated: shared, nested: { evidence: shared }, actualNull: null });
  const text = await blob.text();
  const result = JSON.parse(text);
  assert.equal(blob.type, 'application/json');
  assert.equal(result.exportVersion, 1);
  assert.deepEqual(result['test/~ evidence'], [shared]);
  assert.equal(result.repeated, null);
  assert.equal(result.nested.evidence, null);
  assert.equal(result.actualNull, null);
  assert.deepEqual(result.references, {
    '/repeated': '/test~1~0 evidence/0',
    '/nested/evidence': '/test~1~0 evidence/0',
  });
  assert.equal(text.split(shared.marker).length, 2);
});

test('u106#25 P2-1: the result export rejects over-budget entries and text', async () => {
  assert.ok(await exportBlob({ entries: Array(100).fill(null) }) instanceof Blob);
  await assert.rejects(exportBlob({ entries: Array(150_001).fill(null) }), { code: 'ui.error.snapshotComplex' });
  await assert.rejects(exportBlob({ text: 'x'.repeat(4_194_305) }), { code: 'ui.error.snapshotComplex' });
});
