import { createBrowserWork } from '../site/browser-work.mjs';
import { DiagnosticError, msg } from '../site/diagnostics.mjs';

// One worker for the page; the existing bridge queues requests and times out stuck ones.
export const requestWork = createBrowserWork();

export function issuesOf(error) {
  return error instanceof DiagnosticError ? error.issues : [msg('ui.error.unexpected')];
}

/** Apply a patch for some snapshot keys through the worker, which validates the whole snapshot. */
export function applyGroup(snapshot, keys, patch, signal) {
  return requestWork('group', { snapshot, keys, text: JSON.stringify(patch) }, signal);
}

export function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
