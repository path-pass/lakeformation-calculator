import { DiagnosticError, msg } from './diagnostics.mjs';

export function requestWork(operation, input, signal, {
  timeout = 10_000,
  createWorker = () => new Worker(new URL('./browser-worker.mjs', import.meta.url), { type: 'module' }),
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const worker = createWorker();
    function finish(settle, value) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      settle(value);
    }
    function abort() {
      finish(reject, signal.reason);
    }
    const timer = setTimeout(() => finish(reject, new DiagnosticError(msg('ui.error.snapshotComplex'))), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.issues) finish(reject, new DiagnosticError(data.issues));
      else if (data.failed) finish(reject, new Error('Worker failed'));
      else finish(resolve, data.value);
    };
    worker.onerror = event => {
      event.preventDefault?.();
      finish(reject, event.error ?? new Error('Worker failed'));
    };
    worker.onmessageerror = () => finish(reject, new Error('Worker response could not be read'));
    try {
      worker.postMessage({ operation, ...input });
    } catch (error) {
      finish(reject, error);
    }
  });
}
