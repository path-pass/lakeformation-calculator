// Shapes one table of a simulation result for the "what can they see" answer.
// Statuses and row conditions are taken from rows.columns / rows.samples as computed; nothing is re-derived.
import { decisionSignature, grantAndFilterRecords, normalStatus, uncertaintyCauses } from './evidence.js';

const plainPredicates = new Set(['TRUE', 'FALSE', '?', undefined, null]);

/**
 * Whether a visible column's rows are determined comes only from the calculation's `rowRange`, which counts the
 * paths that take effect. It is read first, so a condition shown as TRUE never reads as "all rows" while the
 * calculation says the range is undetermined. The condition text only tells a known range of all rows from a filtered one.
 */
function columnScope(column) {
  const status = normalStatus(column.status);
  const predicate = column.predicate;
  const shown = plainPredicates.has(predicate) ? undefined : predicate;
  if (status === 'deny') return { kind: 'hidden' };
  if (status === 'unknown') return { kind: 'unknown', predicate: shown };
  if (column.rowRange !== 'known') return { kind: 'someRowsUnknown', predicate: shown };
  if (predicate === 'TRUE' || predicate === undefined) return { kind: 'allRows' };
  return { kind: 'someRows', predicate };
}

export function tableView(result, tableId, snapshot) {
  const item = result?.resources?.find(entry => entry.resource.id === tableId);
  if (!item) return undefined;
  const columns = Object.entries(item.rows?.columns ?? {}).map(([name, column]) => ({
    name,
    status: normalStatus(column.status),
    predicate: column.predicate,
    evidence: column.evidence ?? [],
    scope: columnScope(column),
  }));
  const sampleRows = snapshot.samples?.[tableId] ?? [];
  const rows = (item.rows?.samples ?? []).map(sample => {
    const input = sampleRows[sample.index] ?? {};
    return {
      index: sample.index,
      cells: columns.map(column => {
        const cell = sample.cells?.[column.name];
        const status = normalStatus(cell?.status);
        const collected = Object.hasOwn(input, column.name);
        return {
          column: column.name,
          status,
          collected,
          value: collected ? input[column.name] : undefined,
          // A denied cell in a visible column is a filtered row; in a hidden column it is the column itself.
          hiddenBy: status === 'deny' ? (column.status === 'deny' ? 'column' : 'row') : undefined,
        };
      }),
    };
  });

  const visible = columns.filter(column => column.status === 'allow');
  const hidden = columns.filter(column => column.status === 'deny');
  const unknown = columns.filter(column => column.status === 'unknown');
  const limited = visible.filter(column => column.scope.kind === 'someRows' || column.scope.kind === 'someRowsUnknown');
  const select = normalStatus(item.permissions?.SELECT?.status ?? item.missing?.status);
  const anyUnknown = unknown.length > 0 || limited.some(column => column.scope.kind === 'someRowsUnknown')
    || rows.some(row => row.cells.some(cell => cell.status === 'unknown'));
  let outcome;
  if (!columns.length) outcome = select === 'allow' ? 'all' : select === 'deny' ? 'none' : 'unknown';
  else if (visible.length === columns.length && !limited.length && !anyUnknown) outcome = 'all';
  else if (visible.length) outcome = 'partial';
  else if (unknown.length) outcome = 'unknown';
  else outcome = 'none';

  // Reasons: columns merge only when status, row condition and decisive evidence are all identical.
  const groups = new Map();
  for (const column of columns) {
    const key = decisionSignature(column);
    if (!groups.has(key)) {
      groups.set(key, {
        columns: [],
        status: column.status,
        scope: column.scope,
        predicate: column.predicate,
        evidence: column.evidence,
        records: grantAndFilterRecords(column.evidence, snapshot),
        causes: uncertaintyCauses(column.evidence),
      });
    }
    groups.get(key).columns.push(column.name);
  }
  // Sample cells can be uncertain for their own reasons (for example a missing sample value).
  const cellCauses = new Set();
  for (const sample of item.rows?.samples ?? []) {
    for (const cell of Object.values(sample.cells ?? {})) {
      if (normalStatus(cell?.status) === 'unknown') uncertaintyCauses(cell.evidence).forEach(cause => cellCauses.add(cause));
    }
  }

  const select$ = item.permissions?.SELECT;
  return {
    resource: item.resource,
    outcome,
    anyUnknown,
    columns,
    rows,
    counts: { total: columns.length, visible: visible.length, hidden: hidden.length, unknown: unknown.length },
    limited,
    hidden,
    unknown,
    reasons: [...groups.values()],
    causes: [...new Set([...[...groups.values()].flatMap(group => group.causes), ...cellCauses])],
    facts: {
      describe: normalStatus(item.permissions?.DESCRIBE?.status ?? item.metadata?.status),
      grantable: select$?.grantable ? normalStatus(select$.grantable.status) : 'notApplicable',
      grantableEvidence: select$?.grantable?.evidence ?? [],
      metadataColumns: (item.metadata?.columns ?? []).map(column => column.name ?? column),
      metadataStatus: normalStatus(item.metadata?.status),
    },
  };
}
