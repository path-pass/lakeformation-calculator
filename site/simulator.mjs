import { buildGrants, evaluateGrant, permission } from './grants.mjs';
import { buildRows } from './rows.mjs';
import { evaluateOperation } from './operations.mjs';
import { evaluateIam, resourceArn } from './iam.mjs';
import { simulationBudgetError, simulationWork } from './work-budget.mjs';
import { evidenceId, recordIds } from './evidence.mjs';
import { DiagnosticError, msg } from './diagnostics.mjs';
import { savedExpressionRecords } from './lf-tag-input.mjs';

function jsonResult(value, copied = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;
  if (copied.has(value)) return copied.get(value);
  const result = Array.isArray(value)
    ? value.map(item => jsonResult(item, copied) ?? null)
    : Object.fromEntries(Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, jsonResult(item, copied)]));
  copied.set(value, result);
  return result;
}

export function simulate(snapshot, query) {
  const principals = snapshot.principals;
  const principal = principals.find(item => item.id === query.principalId);
  if (!principal) throw new DiagnosticError(msg('input.principal'));
  const work = simulationWork(snapshot);
  const grants = new Map();
  const rows = new Map();
  const resourceIndex = new Map(snapshot.resources.map(item => [item.id, item]));
  const expressions = savedExpressionRecords(snapshot);

  function entries(principalId) {
    if (!grants.has(principalId)) {
      const identity = principals.find(item => item.id === principalId);
      const error = identity && simulationBudgetError(work, grants.size + 1);
      if (error) throw new DiagnosticError(error);
      grants.set(principalId, identity ? buildGrants(snapshot, identity, query) : new Map());
    }
    return grants.get(principalId);
  }

  function entry(id, principalId = principal.id) {
    return entries(principalId).get(id);
  }

  const api = {
    entries: entries(principal.id),
    entry,
    arn: resource => resourceArn(resource, snapshot.resources),
    permission(id, action, { principalId, grantable = false } = {}) {
      const item = entry(id, principalId);
      if (item) return permission(item, action, grantable);
      const records = recordIds([id, principalId ?? principal.id]);
      return { status: 'unknown', evidence: [{
        id: evidenceId('R1:resource-unresolved', records, action, grantable), rule: 'R1',
        ...msg('input.resourceUnresolved', { action }), records, kind: 'missingEvidence',
      }] };
    },
    rows(id, principalId = principal.id, internalOptions) {
      const item = entry(id, principalId);
      if (!item) return { columns: {}, samples: [], evidence: [] };
      const identity = principals.find(candidate => candidate.id === principalId);
      if (internalOptions) return buildRows(snapshot, identity, item, query, { ...internalOptions, expressions, resources: resourceIndex });
      if (!rows.has(item)) rows.set(item, buildRows(snapshot, identity, item, query, { expressions, resources: resourceIndex }));
      return rows.get(item);
    },
    iam(request) {
      return evaluateIam(snapshot, {
        principalId: principal.id,
        ...request,
        resource: api.arn(request.resource),
        resourceAccount: request.resourceAccount ?? request.resource?.account,
        context: { ...query.context?.iam, ...request.context },
      });
    },
    grant: operation => evaluateGrant(snapshot, principal, operation, api.entries, query),
  };
  const operation = query.operation?.type
    ? evaluateOperation(snapshot, principal, query.operation, api, query)
    : null;
  const resources = Array.from(api.entries.values())
    .filter(item => !query.region || item.resource.region === query.region)
    .map(item => ({
      resource: item.resource,
      permissions: item.permissions,
      missing: item.missing,
      metadata: item.metadata,
      hybrid: item.hybrid,
      lfTags: item.lfTags,
      columnLfTags: item.columnLfTags,
      rows: ['table', 'view'].includes(item.resource.type) && Array.isArray(item.resource.columns)
        ? api.rows(item.resource.id) : undefined,
      evidence: item.evidence,
    }));
  // Keep shared evidence objects in memory and expand them only when exporting JSON.
  return jsonResult({ ruleVersion: '1.2.0', schemaVersion: snapshot.schemaVersion, query, resources, operation });
}
