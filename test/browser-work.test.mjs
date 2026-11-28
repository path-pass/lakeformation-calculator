import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker as Thread } from 'node:worker_threads';
import { demoQuery, demoSnapshot } from '../site/demo.mjs';
import * as browserWork from '../site/browser-work.mjs';

function realWorker(t) {
  const script = new URL('../site/browser-worker.mjs', import.meta.url).href;
  const thread = new Thread(
    `const { parentPort } = require('node:worker_threads');
    globalThis.self = { postMessage: data => parentPort.postMessage(data) };
    import(${JSON.stringify(script)}).then(() => {
      parentPort.on('message', data => self.onmessage({ data }));
    });`,
    { eval: true },
  );
  t.after(() => thread.terminate());
  const worker = {
    postMessage: data => thread.postMessage(data),
    terminate: () => thread.terminate(),
  };
  thread.on('message', data => worker.onmessage({ data }));
  thread.on('error', error => worker.onerror({ error }));
  return worker;
}

const createWork = options => browserWork.createBrowserWork?.(options)
  ?? ((operation, input, signal) => browserWork.requestWork(operation, input, signal, options));

test('u106#24 P2-1 and #26 P2-1: a loaded worker handles sequential requests without fetching scripts again', async t => {
  let created = 0;
  const work = createWork({ createWorker() {
    assert.equal(++created, 1, 'loading a fresh worker would need the static origin');
    return realWorker(t);
  } });
  const snapshot = await work('parse', { text: JSON.stringify(demoSnapshot) });
  const { result, download } = await work('simulate', { snapshot, query: demoQuery });
  assert.equal(result.operation.status, 'allow');
  assert.ok(download instanceof Blob);
  assert.equal(JSON.parse(await download.text()).query.principalId, demoQuery.principalId);
});

test('a stalled worker is terminated and recreated, then the next request succeeds', async () => {
  let created = 0;
  let stopped = 0;
  let reply;
  const work = createWork({ timeout: 30, createWorker() {
    if (++created === 1) return { postMessage() {}, terminate() { stopped++; } };
    reply = { postMessage() { queueMicrotask(() => reply.onmessage({ data: { value: 'recovered' } })); } };
    return reply;
  } });
  await assert.rejects(work('parse', { text: '{}' }), { code: 'ui.error.snapshotComplex' });
  assert.equal(stopped, 1);
  assert.equal(created, 2);
  assert.equal(await work('parse', { text: '{}' }), 'recovered');
  assert.equal(created, 2);
});

test('an unavailable worker after a timeout gives an explicit diagnostic', async () => {
  let created = 0;
  let online = false;
  const work = createWork({ timeout: 20, createWorker() {
    if (++created === 1) return { postMessage() {}, terminate() {} };
    if (!online) throw new Error('offline');
    const worker = { postMessage() { queueMicrotask(() => worker.onmessage({ data: { value: 'recovered' } })); } };
    return worker;
  } });
  await assert.rejects(work('parse', { text: '{}' }), { code: 'ui.error.snapshotComplex' });
  await assert.rejects(work('parse', { text: '{}' }), { code: 'ui.error.workerUnavailable' });
  online = true;
  assert.equal(await work('parse', { text: '{}' }), 'recovered');
  assert.equal(created, 4);
});

test('u106#29 P3-1: a failed Worker module load can retry in the same browser client', async () => {
  let online = true;
  let created = 0;
  const work = createWork({ timeout: 20, createWorker() {
    created++;
    const worker = {
      postMessage(message) {
        if (online && !message.stall) queueMicrotask(() => worker.onmessage({ data: { value: message.value } }));
      },
      terminate() {},
    };
    if (!online) queueMicrotask(() => worker.onerror({}));
    return worker;
  } });
  assert.equal(await work('simulate', { value: 'online' }), 'online');
  online = false;
  await assert.rejects(work('simulate', { stall: true }), { code: 'ui.error.snapshotComplex' });
  await assert.rejects(work('simulate', {}), { code: 'ui.error.workerUnavailable' });
  online = true;
  assert.equal(await work('simulate', { value: 'restored' }), 'restored');
  assert.equal(await work('simulate', { value: 'reused' }), 'reused');
  assert.equal(created, 4);
});

test('superseding an active request keeps the worker and discards the old reply', async () => {
  const sent = [];
  const worker = { postMessage: message => sent.push(message.text), terminate: () => assert.fail('a canceled request must not terminate the worker') };
  const work = createWork({ createWorker: () => worker });
  const controller = new AbortController();
  const superseded = work('parse', { text: 'old' }, controller.signal);
  await Promise.resolve();
  assert.deepEqual(sent, ['old']);
  controller.abort();
  await assert.rejects(superseded, { name: 'AbortError' });
  const next = work('parse', { text: 'new' });
  assert.deepEqual(sent, ['old']);
  worker.onmessage({ data: { value: 'discarded' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['old', 'new']);
  worker.onmessage({ data: { value: 'new result' } });
  assert.equal(await next, 'new result');
});

test('grouped edits still use shared JSON diagnostics', async t => {
  const work = createWork({ createWorker: () => realWorker(t) });
  await assert.rejects(work('group', {
    snapshot: demoSnapshot, keys: ['resources'], text: '{\n "resources": []\n "samples": {}\n}',
  }), { code: 'input.jsonSyntaxAt', params: { line: 3, column: 2 } });
});
