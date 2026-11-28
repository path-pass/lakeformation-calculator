import { DiagnosticError, msg } from './diagnostics.mjs';

export function resultBlob(result) {
  let remainingEntries = 150_000;
  let remainingText = 4 * 1024 * 1024;
  const tooComplex = () => new DiagnosticError(msg('ui.error.snapshotComplex'));
  const paths = new WeakMap();
  const references = Object.create(null);
  // JSON visits the reference index last, after collecting all repeated object paths.
  const document = { ...result, exportVersion: 1, references };
  const json = JSON.stringify(document, function (key, value) {
    remainingText -= key.length + (typeof value === 'string' ? value.length : 0);
    if (--remainingEntries < 0 || remainingText < 0) throw tooComplex();
    if (value === null || typeof value !== 'object') return value;

    const parent = paths.get(this);
    const path = parent === undefined ? '' : parent + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
    const first = paths.get(value);
    if (first !== undefined) {
      references[path] = first;
      return null;
    }
    paths.set(value, path);
    return value;
  });
  const blob = new Blob([json, '\n'], { type: 'application/json' });
  if (blob.size > 8 * 1024 * 1024) throw tooComplex();
  return blob;
}
