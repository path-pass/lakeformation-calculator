// The three kinds of questions, the operation groups and their sentence slots, and how a question
// becomes the query the existing simulator accepts. Extra parameters still travel as request JSON.
import { DiagnosticError, msg, parseJson } from '../../site/diagnostics.mjs';

export const kinds = ['data', 'perms', 'op'];

const tableTypes = ['table', 'view'];
const databaseTypes = ['database'];
const catalogTypes = ['catalog'];

/**
 * Each operation lists the slots its sentence shows. `target` names the resource types it accepts.
 * Sentence templates live in the message tables under `app.op.sentence.<template>`.
 */
export const operationGroups = [
  { id: 'query', ops: ['AthenaSelect', 'GlueSparkSelect'] },
  { id: 'catalogRead', ops: ['GetDatabase', 'GetTable'] },
  { id: 'catalogList', ops: ['GetDatabases', 'GetTables', 'SearchTables'] },
  { id: 'catalogWrite', ops: ['CreateDatabase', 'CreateTable', 'UpdateDatabase', 'UpdateTable', 'DeleteDatabase', 'DeleteTable'] },
  { id: 'files', ops: ['S3GetObject', 'EmrS3GetObject', 'GetTemporaryDataLocationCredentials'] },
  { id: 'governance', ops: ['GrantPermissions', 'CreateLFTagExpression', 'UpdateLFTagExpression', 'CreateRLSPolicy', 'UpdateRLSPolicy',
    'AttachRLSPolicy', 'DetachRLSPolicy', 'ListRLSPolicies', 'ListRLSPolicyAttachments'] },
  { id: 'other', ops: ['CatalogEntry', 'EmrExecuteUdf', 'custom'] },
];

export const operationSpec = {
  AthenaSelect: { template: 'query', target: tableTypes, columns: true },
  GlueSparkSelect: { template: 'query', target: tableTypes, columns: true },
  GetDatabase: { template: 'read', target: databaseTypes },
  GetTable: { template: 'read', target: tableTypes },
  GetDatabases: { template: 'listDatabases', target: catalogTypes, optionalTarget: true, shareType: true },
  GetTables: { template: 'listTables', target: databaseTypes },
  SearchTables: { template: 'searchTables', target: catalogTypes, optionalTarget: true, shareType: true },
  CreateDatabase: { template: 'write', target: catalogTypes },
  CreateTable: { template: 'write', target: databaseTypes },
  UpdateDatabase: { template: 'write', target: databaseTypes },
  UpdateTable: { template: 'write', target: tableTypes },
  DeleteDatabase: { template: 'write', target: databaseTypes },
  DeleteTable: { template: 'write', target: tableTypes },
  S3GetObject: { template: 'readPath', path: true },
  EmrS3GetObject: { template: 'readPath', path: true },
  GetTemporaryDataLocationCredentials: { template: 'fileCredentials', target: tableTypes },
  GrantPermissions: { template: 'grant', proposedGrant: true },
  CreateLFTagExpression: { template: 'manage', json: true },
  UpdateLFTagExpression: { template: 'manage', json: true },
  CreateRLSPolicy: { template: 'manage', json: true },
  UpdateRLSPolicy: { template: 'manage', json: true },
  AttachRLSPolicy: { template: 'manage', json: true },
  DetachRLSPolicy: { template: 'manage', json: true },
  ListRLSPolicies: { template: 'manage', json: true },
  ListRLSPolicyAttachments: { template: 'manage', json: true },
  CatalogEntry: { template: 'catalogEntry', target: catalogTypes },
  EmrExecuteUdf: { template: 'udf', target: ['udf'] },
  // As before, the API name of "Other API (JSON)" is operation.type in the request JSON.
  custom: { template: 'custom', json: true, apiFromJson: true },
};

export const shareTypes = ['LOCAL', 'FOREIGN', 'FEDERATED', 'ALL'];
const apiName = /^[A-Za-z][A-Za-z0-9]{0,79}$/;

export function groupOf(type) {
  return operationGroups.find(group => group.ops.includes(type))?.id;
}

export const emptyRequestJson = '{\n  "operation": {},\n  "context": {}\n}';

export function defaultQuestion() {
  return {
    kind: 'data',
    principalId: 'analyst',
    tableId: 'orders',
    databaseId: '',
    op: {
      type: 'AthenaSelect', targetId: 'orders', columns: ['id', 'total'], path: '', shareType: 'LOCAL',
      requestJson: JSON.stringify({
        operation: {
          engineVersion: 3, workgroupMode: 'iam',
          workgroupArn: 'arn:aws:athena:ap-northeast-1:111122223333:workgroup/synthetic',
          resultMode: 'managed', defaultDatabaseId: 'default',
          evidence: { resultConfiguration: { id: 'demo-managed-results', status: 'allow' } },
        },
        context: {},
      }, null, 2),
      proposedGrant: undefined,
    },
  };
}

/** The slots a question needs, with the ids it currently points at. */
export function slotsOf(question) {
  const slots = [{ slot: 'principal', id: question.principalId, collection: 'principals' }];
  if (question.kind === 'data') slots.push({ slot: 'table', id: question.tableId, collection: 'resources', types: tableTypes });
  if (question.kind === 'perms' && question.databaseId) slots.push({ slot: 'database', id: question.databaseId, collection: 'resources', types: databaseTypes, optional: true });
  if (question.kind === 'op') {
    const spec = operationSpec[question.op.type] ?? operationSpec.custom;
    if (spec.target && (question.op.targetId || !spec.optionalTarget)) {
      slots.push({ slot: 'target', id: question.op.targetId, collection: 'resources', types: spec.target, optional: spec.optionalTarget });
    }
    if (spec.proposedGrant && question.op.proposedGrant?.principalId) {
      slots.push({ slot: 'recipient', id: question.op.proposedGrant.principalId, collection: 'principals' });
    }
  }
  return slots;
}

/**
 * Which selected ids no longer exist in the scenario. Missing selections are reported separately,
 * so a blank scenario and a deleted table lead to different prompts.
 */
export function questionProblems(question, snapshot) {
  const problems = [];
  for (const slot of slotsOf(question)) {
    const list = snapshot[slot.collection] ?? [];
    if (!slot.id) {
      if (!slot.optional) problems.push({ ...slot, problem: 'missing' });
      continue;
    }
    const record = list.find(item => item.id === slot.id);
    if (!record) problems.push({ ...slot, problem: 'deleted' });
    else if (slot.types && !slot.types.includes(record.type)) problems.push({ ...slot, problem: 'wrongType' });
  }
  if (question.kind === 'op') {
    const spec = operationSpec[question.op.type] ?? operationSpec.custom;
    if (spec.path && !question.op.path.trim()) problems.push({ slot: 'path', problem: 'missing' });
    if (spec.apiFromJson) {
      let type;
      try { type = readRequestJson(question.op.requestJson).operation.type; } catch { type = undefined; }
      if (typeof type !== 'string' || !apiName.test(type)) problems.push({ slot: 'apiName', problem: 'missing' });
    }
    if (spec.proposedGrant && !question.op.proposedGrant) problems.push({ slot: 'proposedGrant', problem: 'missing' });
  }
  return problems;
}

function readRequestJson(text) {
  if (text.length > 65536) throw new DiagnosticError(msg('ui.error.requestSize'));
  const value = parseJson(text.trim() ? text : '{}');
  const object = entry => entry && typeof entry === 'object' && !Array.isArray(entry);
  if (!object(value) || value.operation !== undefined && !object(value.operation)
      || value.context !== undefined && !object(value.context)) throw new DiagnosticError(msg('ui.error.requestShape'));
  return { operation: value.operation ?? {}, context: value.context ?? {} };
}

/**
 * The simulator request for a question, plus records that exist only for this request
 * (a proposed grant's new data filter) and are never written to the scenario.
 */
export function buildRequest(question, snapshot) {
  const query = { principalId: question.principalId };
  if (question.kind !== 'op') return { query, snapshot };
  const { type } = question.op;
  const spec = operationSpec[type] ?? operationSpec.custom;
  const extra = readRequestJson(question.op.requestJson);
  const apiType = spec.apiFromJson ? extra.operation.type : type;
  if (typeof apiType !== 'string' || !apiName.test(apiType)) throw new DiagnosticError(msg('app.ask.apiNameMissing'));
  const operation = { type: apiType, ...extra.operation, type: apiType };
  if (spec.target && question.op.targetId) operation.targetId = question.op.targetId;
  if (spec.columns && question.op.columns?.length) operation.columns = [...question.op.columns];
  if (spec.path) operation.path = question.op.path.trim();
  if (spec.shareType && question.op.shareType) operation.resourceShareType = question.op.shareType;
  if (spec.shareType && question.op.targetId) operation.catalogId = question.op.targetId;
  let requestSnapshot = snapshot;
  if (spec.proposedGrant && question.op.proposedGrant) {
    const { grant, filter } = question.op.proposedGrant.records;
    operation.grant = grant;
    if (filter) requestSnapshot = { ...snapshot, filters: [...(snapshot.filters ?? []), filter] };
  }
  query.context = extra.context;
  query.operation = operation;
  return { query, snapshot: requestSnapshot };
}

/**
 * Whose table permissions a query operation used for the source table.
 * Mirrors the engine's choice; when it cannot be told from the request, the answer omits the data summary.
 */
export function sourceActor(question, snapshot) {
  if (question.kind !== 'op') return question.principalId;
  let operation = {};
  try { operation = readRequestJson(question.op.requestJson).operation; } catch { return null; }
  const exists = id => (snapshot.principals ?? []).some(item => item.id === id) ? id : null;
  if (question.op.type === 'AthenaSelect') {
    const mode = operation.workgroupMode ?? 'iam';
    if (['iamPropagation', 'identityCenter'].includes(mode)) return exists(operation.propagationPrincipalId);
    return question.principalId;
  }
  if (question.op.type === 'GlueSparkSelect') return exists(operation.executionPrincipalId);
  return null;
}

/** The key a result belongs to: a result is shown only while both scenario version and question match. */
export function resultKey(version, question) {
  return JSON.stringify([version, question.kind === 'op' ? question : { kind: 'view', principalId: question.principalId }]);
}

/** Keep the selections that exist in a newly loaded scenario and clear the rest. */
export function clearMissing(question, snapshot) {
  const has = (collection, id) => (snapshot[collection] ?? []).some(item => item.id === id);
  const keep = (collection, id) => (id && has(collection, id) ? id : '');
  return {
    ...question,
    principalId: keep('principals', question.principalId),
    tableId: keep('resources', question.tableId),
    databaseId: keep('resources', question.databaseId),
    op: { ...question.op, targetId: keep('resources', question.op.targetId), proposedGrant: undefined },
  };
}
