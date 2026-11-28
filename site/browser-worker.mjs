import { DiagnosticError, msg, parseJson } from './diagnostics.mjs';
import { maxSnapshotBytes, parseSnapshot, validateSnapshot } from './snapshot.mjs';
import { simulate } from './simulator.mjs';
import { resultBlob } from './result-export.mjs';

function applyGroup({ text, keys, snapshot, addition }) {
  if (new TextEncoder().encode(text).length > maxSnapshotBytes()) throw new DiagnosticError(msg('ui.error.groupSize'));
  const patch = parseJson(text);
  if (!patch || Array.isArray(patch) || typeof patch !== 'object' || Object.keys(patch).some(key => !keys.includes(key))) {
    throw new DiagnosticError(msg('ui.error.groupKeys', { keys: keys.join(', ') }));
  }
  if (addition) {
    const { collection, record } = addition;
    const existing = patch[collection];
    if (existing == null || Array.isArray(existing)) patch[collection] = [...(existing ?? []), record];
  }
  const next = { ...snapshot, ...patch };
  const errors = validateSnapshot(next);
  if (errors.length) throw new DiagnosticError(errors);
  if (new TextEncoder().encode(JSON.stringify(next)).length > maxSnapshotBytes()) throw new DiagnosticError(msg('input.snapshotSize'));
  return next;
}

self.onmessage = async ({ data }) => {
  try {
    const { operation, file, text, snapshot, query } = data;
    let value;
    switch (operation) {
      case 'parse':
        if (file?.size > maxSnapshotBytes()) throw new DiagnosticError(msg('input.snapshotSize'));
        value = parseSnapshot(file ? await file.text() : text);
        break;
      case 'group':
        value = applyGroup(data);
        break;
      case 'simulate': {
        const result = simulate(snapshot, query);
        value = { result, download: resultBlob(result) };
        break;
      }
      default:
        throw new Error('Unknown worker operation');
    }
    self.postMessage({ value });
  } catch (error) {
    self.postMessage(error instanceof DiagnosticError ? { issues: error.issues } : { failed: true });
  }
};
