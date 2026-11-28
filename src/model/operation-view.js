// Shapes an operation result: the overall status first, then the group-specific outputs.
// Every status comes from the result; an empty list and a denied list request stay distinct.
import { normalStatus, stepActors } from './evidence.js';
import { groupOf } from './question.js';

const knownOutputs = ['metadata', 'items', 'unresolvedItems', 'vending', 'viewRange', 'credential', 'resultRead'];
const internal = new Set(['status', 'steps', 'evidence', 'targetId', 'source', ...knownOutputs]);

function stepView(step, snapshot) {
  const actors = stepActors(step.evidence, snapshot);
  return {
    id: step.id,
    status: normalStatus(step.status),
    evidence: step.evidence ?? [],
    // Name an identity only when the step's own evidence attributes it to exactly one.
    actor: actors.length === 1 ? actors[0] : undefined,
    steps: (step.steps ?? []).map(child => stepView(child, snapshot)),
  };
}

export function operationView(result, question, snapshot) {
  const operation = result?.operation;
  if (!operation) return undefined;
  const type = result.query?.operation?.type ?? question.op.type;
  const group = groupOf(question.op.type) ?? 'other';
  const status = normalStatus(operation.status);
  const steps = (operation.steps ?? []).map(step => stepView(step, snapshot));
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
    const items = (operation.items ?? []).map(item => ({ id: item.id, name: item.name ?? item.id, type: item.type, status: normalStatus(item.status) }));
    view.list = {
      // A denied request lists nothing because it never ran, which is different from an empty answer.
      requestDenied: status === 'deny',
      items,
      unknown: items.filter(item => item.status === 'unknown').length,
      unresolved: (operation.unresolvedItems ?? []).length,
    };
  }
  if (operation.credential) view.credential = operation.credential;
  if (operation.viewRange) view.viewRange = { status: normalStatus(operation.viewRange.status), evidence: operation.viewRange.evidence ?? [] };
  if (operation.vending) view.vending = operation.vending;
  view.otherOutputs = Object.fromEntries(Object.entries(operation).filter(([key]) => !internal.has(key)));
  return view;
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
