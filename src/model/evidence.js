// Helpers that read the evidence the calculation modules already return.
// Nothing here decides permissions; it only groups and labels existing results.

const statuses = new Set(['allow', 'deny', 'unknown', 'notApplicable']);

/** The status recorded inside an evidence id: `code|[records, rule, status, params, kind, extra]`. */
export function evidenceStatus(item) {
  if (statuses.has(item?.status)) return item.status;
  if (typeof item?.id !== 'string') return undefined;
  const at = item.id.indexOf('|');
  if (at === -1) return undefined;
  try {
    const parts = JSON.parse(item.id.slice(at + 1));
    return statuses.has(parts[2]) ? parts[2] : undefined;
  } catch {
    return undefined;
  }
}

export function normalStatus(status) {
  return statuses.has(status) ? status : 'unknown';
}

/** A stable signature of a decision: same status, same row condition and the same decisive diagnostics and records. */
export function decisionSignature({ status, predicate, evidence }) {
  const ids = (evidence ?? []).map(item => typeof item?.id === 'string' ? item.id : JSON.stringify(item)).sort();
  return JSON.stringify([normalStatus(status), predicate ?? null, ids]);
}

export function recordsOf(evidence) {
  const out = [];
  for (const item of evidence ?? []) {
    for (const record of item?.records ?? []) if (typeof record === 'string' && !out.includes(record)) out.push(record);
  }
  return out;
}

/** Records of an evidence list that are grants or data filters in the scenario, for the record chips. */
export function grantAndFilterRecords(evidence, snapshot) {
  const grants = new Set((snapshot.grants ?? []).map(item => item.id));
  const filters = new Set((snapshot.filters ?? []).map(item => item.id));
  return recordsOf(evidence).filter(id => grants.has(id) || filters.has(id))
    .map(id => ({ id, kind: grants.has(id) ? 'grant' : 'filter' }));
}

/**
 * Why a decision is uncertain, from the diagnostic codes of its unknown evidence.
 * Each cause names the scenario fix that matches it; other causes only show their diagnostic text.
 */
export function uncertaintyCauses(evidence) {
  // Row evidence ids do not carry a status, so known codes are matched directly and the rest by status or kind.
  const causes = new Set();
  for (const item of evidence ?? []) {
    if (item?.code === 'grant.incompleteGrantCollection') causes.add('grantsIncomplete');
    else if (item?.code === 'row.sampleColumnMissing') causes.add('sampleMissing');
    else if (evidenceStatus(item) === 'unknown' || item?.kind === 'missingEvidence') causes.add('other');
  }
  return [...causes];
}

/** Principal ids that a step's evidence can be attributed to: IAM records and grants name their principal. */
export function stepActors(evidence, snapshot) {
  const iam = new Map((snapshot.iam ?? []).map(item => [item.id, item.principalId]));
  const grants = new Map((snapshot.grants ?? []).map(item => [item.id, item.principalId]));
  const actors = new Set();
  for (const record of recordsOf(evidence)) {
    const actor = iam.get(record) ?? grants.get(record);
    if (typeof actor === 'string') actors.add(actor);
  }
  return [...actors];
}

export function docLinks(evidence) {
  const links = [];
  for (const item of evidence ?? []) {
    for (const source of item?.sources ?? []) {
      const url = source?.url ?? source;
      try {
        const link = new URL(url);
        if (link.protocol === 'https:' && !links.some(entry => entry.url === link.href)) {
          links.push({ url: link.href, title: source.title ?? link.hostname + link.pathname, quote: source.quote });
        }
      } catch {
        // Sources are optional when the conclusion comes from the scenario itself.
      }
    }
  }
  return links;
}
