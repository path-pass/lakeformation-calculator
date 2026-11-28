import { DiagnosticError, msg } from './diagnostics.mjs';

export function createBrowserWork({
  timeout = 10_000,
  createWorker = () => new Worker(new URL('./browser-worker.mjs', import.meta.url), { type: 'module' }),
} = {}) {
  let worker;
  let active;
  let unavailable;
  let queue = Promise.resolve();

  function workerUnavailable() {
    unavailable = new DiagnosticError(msg('ui.error.workerUnavailable'));
    active?.reject(unavailable);
  }

  function startWorker() {
    try {
      const current = createWorker();
      worker = current;
      unavailable = undefined;
      current.onmessage = ({ data }) => {
        if (current !== worker || !active) return;
        if (data.issues) active.reject(new DiagnosticError(data.issues));
        else if (data.failed) active.reject(new Error('Worker failed'));
        else active.resolve(data.value);
      };
      current.onerror = event => {
        event.preventDefault?.();
        if (current === worker) workerUnavailable();
      };
      current.onmessageerror = () => {
        if (current === worker) active?.reject(new Error('Worker response could not be read'));
      };
    } catch {
      workerUnavailable();
    }
  }

  function execute(message) {
    if (unavailable) return Promise.reject(unavailable);
    return new Promise((resolve, reject) => {
      function finish(settle, value) {
        clearTimeout(timer);
        active = undefined;
        settle(value);
      }
      const timer = setTimeout(() => {
        active.reject(new DiagnosticError(msg('ui.error.snapshotComplex')));
        worker.terminate();
        worker = undefined;
        startWorker();
      }, timeout);
      active = { resolve: value => finish(resolve, value), reject: error => finish(reject, error) };
      try {
        worker.postMessage(message);
      } catch (error) {
        active.reject(error);
      }
    });
  }

  startWorker();
  return function requestWork(operation, input, signal) {
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      // Wait for the actual reply or timeout even when the UI no longer needs the result.
      queue = queue.then(async () => {
        if (!signal?.aborted) resolve(await execute({ ...input, operation }));
      }).catch(reject).finally(() => signal?.removeEventListener('abort', abort));
    });
  };
}
