import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker as Thread } from 'node:worker_threads';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';

function browserWorker(script) {
  const thread = new Thread(
    `const { parentPort } = require('node:worker_threads');
    globalThis.self = { postMessage: data => parentPort.postMessage(data) };
    import(${JSON.stringify(script)}).then(() => {
      parentPort.on('message', data => self.onmessage({ data }));
    });`,
    { eval: true },
  );
  const worker = {
    postMessage: data => thread.postMessage(data),
    terminate: () => thread.terminate(),
  };
  thread.on('message', data => worker.onmessage({ data }));
  thread.on('error', error => worker.onerror({ error }));
  return worker;
}

const realWorker = () => browserWorker(new URL('../site/browser-worker.mjs', import.meta.url).href);

async function client() {
  return (await import('../site/browser-work.mjs')).requestWork;
}

test('a stalled request is terminated and the next request can parse and simulate', async () => {
  const requestWork = await client();
  const stalled = new Thread('require("node:worker_threads").parentPort.on("message", () => {});', { eval: true });
  let stopped;
  try {
    await assert.rejects(requestWork('parse', { text: '{}' }, undefined, {
      timeout: 50,
      createWorker: () => ({
        postMessage: data => stalled.postMessage(data),
        terminate: () => { stopped = stalled.terminate(); },
      }),
    }), { code: 'ui.error.snapshotComplex' });
    assert.equal(typeof await stopped, 'number');
    const options = { createWorker: realWorker };
    const snapshot = await requestWork('parse', { text: JSON.stringify(demoSnapshot) }, undefined, options);
    const result = await requestWork('simulate', { snapshot, query: demoQuery }, undefined, options);
    assert.equal(result.query.principalId, demoQuery.principalId);
    assert.ok(result.resources.length);
  } finally {
    await stalled.terminate();
  }
});

test('superseded work aborts and grouped edits use shared JSON diagnostics', async () => {
  const requestWork = await client();
  const options = { createWorker: realWorker };
  const controller = new AbortController();
  const superseded = requestWork('parse', { text: JSON.stringify(demoSnapshot) }, controller.signal, options);
  controller.abort();
  await assert.rejects(superseded, { name: 'AbortError' });
  await assert.rejects(requestWork('group', {
    snapshot: demoSnapshot, keys: ['resources'], text: '{\n "resources": []\n "samples": {}\n}',
  }, undefined, options), {
    code: 'input.jsonSyntaxAt', params: { line: 3, column: 2 },
  });
});
