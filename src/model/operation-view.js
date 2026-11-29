// Shapes an operation result: the overall status first, then the group-specific outputs.
// Every status comes from the result; an empty list and a denied list request stay distinct.
import { normalStatus, stepActors } from './evidence.js';
import { groupOf } from './question.js';
import { tableView } from './table-view.js';

const knownOutputs = ['metadata', 'items', 'unresolvedItems', 'vending', 'viewRange', 'credential', 'resultRead', 'sourcePrincipal', 'sourceAccess'];
const internal = new Set(['status', 'steps', 'evidence', 'targetId', 'source', ...knownOutputs]);

function stepView(step, snapshot, sourcePrincipal) {
  const actors = stepActors(step.evidence, snapshot);
  // The source step reads as the identity the calculation reports; a grantee group in its evidence is not the reader.
  const actor = step.id === 'source' && sourcePrincipal ? sourcePrincipal.id ?? undefined
    // Other steps name an identity only when their own evidence attributes them to exactly one.
    : actors.length === 1 ? actors[0] : undefined;
  return {
    id: step.id,
    status: normalStatus(step.status),
    evidence: step.evidence ?? [],
    actor,
    steps: (step.steps ?? []).map(child => stepView(child, snapshot)),
  };
}

export function operationView(result, question, snapshot) {
  const operation = result?.operation;
  if (!operation) return undefined;
  const type = result.query?.operation?.type ?? question.op.type;
  const group = groupOf(question.op.type) ?? 'other';
  const status = normalStatus(operation.status);
  const steps = (operation.steps ?? []).map(step => stepView(step, snapshot, operation.sourcePrincipal));
  const counts = { allow: 0, deny: 0, unknown: 0 };
  for (const step of steps) counts[step.status === 'notApplicable' ? 'allow' : step.status]++;
  const view = { type, group, status, steps, counts, evidence: operation.evidence ?? [], targetId: operation.targetId };

  if (operation.resultRead) {
    view.resultRead = { status: normalStatus(operation.resultRead.status), evidence: operation.resultRead.evidence ?? [] };
  }
  if (operation.metadata) {
    const columns = (operation.metadata.columns ?? []).map(column => column.name ?? column);
    const target = snapshot.resources?.find(item => item.id === operation.targetId);
    const all = (target?.columns ?? []).map(column => column.name);
    view.metadata = {
      status: normalStatus(operation.metadata.status),
      columns,
      omitted: all.filter(name => !columns.includes(name)),
      parameters: operation.metadata.parameters,
    };
  }
  if (group === 'catalogList' || operation.items || operation.unresolvedItems) {
    const entry = item => {
      const resource = snapshot.resources?.find(candidate => candidate.id === item.id);
      return { id: item.id, name: item.name ?? resource?.name ?? item.id, type: item.type ?? resource?.type, status: normalStatus(item.status), evidence: item.evidence ?? [] };
    };
    const items = (operation.items ?? []).map(entry);
    view.list = {
      // A denied request lists nothing because it never ran, which is different from an empty answer.
      requestDenied: status === 'deny',
      items,
      unknown: items.filter(item => item.status === 'unknown').length,
      // What an empty list says depends on the request's status: allowed and empty, or undetermined.
      emptyCode: status === 'allow' ? 'app.op.listEmpty' : 'app.op.listEmptyUnknown',
      // Items the calculation could not decide, each with its own evidence.
      unresolved: (operation.unresolvedItems ?? []).map(entry),
    };
  }
  if (operation.credential) view.credential = operation.credential;
  if (operation.viewRange) {
    const range = operation.viewRange;
    const resource = snapshot.resources?.find(item => item.id === operation.targetId) ?? { id: operation.targetId, name: operation.targetId };
    view.viewRange = {
      status: normalStatus(range.status),
      evidence: range.evidence ?? [],
      // The view's visible columns and sample rows, shaped like a table answer.
      table: range.columns ? tableView({ resources: [{ resource, rows: { columns: range.columns, samples: range.samples ?? [] } }] }, resource.id, snapshot) : undefined,
    };
  }
  if (operation.vending) view.vending = operation.vending;
  view.otherOutputs = Object.fromEntries(Object.entries(operation).filter(([key]) => !internal.has(key)));
  return view;
}

/**
 * The request for the source table's data view of a query operation. The identity is the calculation's
 * `sourcePrincipal`, the table its resolved `targetId`, and the original request's context is kept.
 * Only when the calculation checked the source through Lake Formation (`sourceAccess`): its grants are what the
 * data view shows. Null otherwise; `sourceUnavailable` says why.
 */
export function sourceRequest(result) {
  const operation = result?.operation;
  const actor = operation?.sourcePrincipal?.id;
  if (!actor || !operation.targetId || operation.sourceAccess !== 'lakeFormation') return null;
  const { operation: ignored, ...query } = result.query ?? {};
  return { actor, tableId: operation.targetId, query: { ...query, principalId: actor } };
}

/**
 * Why a query has no source data view, from the calculation's own fields: no identity (with its reason),
 * no resolved target (for example a link whose target is missing), or a source checked through IAM.
 */
export function sourceUnavailable(result) {
  const operation = result?.operation;
  if (!operation?.sourcePrincipal || sourceRequest(result)) return undefined;
  if (!operation.sourcePrincipal.id) return { kind: 'identity', reason: operation.sourcePrincipal.reason };
  if (!operation.targetId) return { kind: 'target' };
  return { kind: operation.sourceAccess === 'iam' ? 'iam' : 'accessUnknown' };
}

/** The headline message code for an operation answer, covering allow, deny and unknown for every group. */
export function headlineCode(view) {
  if (view.status === 'notApplicable') return 'app.op.title.notApplicable';
  if (view.group === 'query' && view.resultRead && view.status === 'allow' && ['deny', 'unknown'].includes(view.resultRead.status)) {
    return `app.op.title.query.allow.read.${view.resultRead.status}`;
  }
  if (view.group === 'catalogList' && view.status !== 'deny' && view.list && !view.list.items.length) {
    return `app.op.title.catalogList.${view.status}.empty`;
  }
  return `app.op.title.${view.group}.${view.status}`;
}
