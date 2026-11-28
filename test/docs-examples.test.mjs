import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import { parseJson } from '../site/diagnostics.mjs';
import { resultBlob } from '../site/result-export.mjs';
import { simulate } from '../site/simulator.mjs';
import { parseSnapshot } from '../site/snapshot.mjs';

function guide(name) {
  return readFile(new URL(`../docs/${name}.md`, import.meta.url), 'utf8');
}

function example(doc) {
  const block = doc.match(/^```json\n([\s\S]*?)\n```$/m);
  assert.ok(block, 'Missing fenced JSON example');
  return block[1];
}

test('the documented snapshot imports and limits totals to US rows', async () => {
  const snapshot = parseSnapshot(example(await guide('snapshot')));
  const result = simulate(snapshot, { principalId: 'analyst' });
  const { rows } = result.resources.find(item => item.resource.id === 'orders');
  assert.deepEqual(rows.samples.map(row => row.cells.total.status), ['allow', 'deny']);
});

test('the documented request runs with the demo and supplies Athena result evidence', async () => {
  const request = parseJson(example(await guide('operations')));
  const { principalId, region, operation: { type, targetId, columns } } = demoQuery;
  const query = {
    principalId, region, context: request.context,
    operation: { ...request.operation, type, targetId, columns },
  };
  const { operation } = simulate(demoSnapshot, query);
  assert.equal(operation.status, 'allow');
  const step = operation.steps.find(item => item.id === 'resultConfiguration');
  assert.equal(step.status, 'allow');
  assert.ok(step.evidence.some(item => item.records.includes('observed-results')));
});

test('the documented result matches the complete export, including its references', async () => {
  const { schemaVersion, principals } = parseSnapshot(example(await guide('snapshot')));
  const snapshot = parseSnapshot(JSON.stringify({ schemaVersion, principals, resources: [], grants: [] }));
  const doc = await guide('result-export');
  const request = doc.match(/` *(\{[^`\n]+\}) *`/);
  assert.ok(request, 'Missing inline operation request');
  // The redesigned UI has no referenced-columns slot for "Other API (JSON)", so nothing prefilled leaks into the request.
  assert.ok(doc.includes('操作选「其它 API（JSON）」'), 'The guide must use the JSON-only operation, which has no prefilled referenced columns');
  const { operation, context = {} } = parseJson(request[1]);
  const query = { principalId: 'analyst', context, operation };
  const result = JSON.parse(await resultBlob(simulate(snapshot, query)).text());
  assert.deepEqual(result, JSON.parse(example(doc)));
});
