import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateOperation } from '../site/operations.mjs'
import { simulate } from '../site/simulator.mjs'

const principal = { id: 'p', type: 'iamRole', account: 'B' }
const region = 'us-east-1'
const columns = [{ name: 'id', type: 'int' }, { name: 'secret', type: 'string' }]
const resource = (id, type, parentId, fields = {}) =>
  ({ id, type, parentId, name: id, account: 'B', region, encryption: { type: 'none' }, ...fields })
const catalog = resource('c', 'catalog')
const database = resource('d', 'database', 'c')
const table = resource('t', 'table', 'd', { columns, registration: 'unregistered', location: 's3://example/orders', storageEncrypted: false })
const allow = { status: 'allow', evidence: [] }
const deny = { status: 'deny', evidence: [] }

function scenario(operation, changes = {}) {
  const resources = changes.resources ?? [catalog, database, table]
  const entries = new Map(resources.map(object => {
    const names = object.columns?.map(column => column.name) ?? []
    return [object.id, {
      resource: object, select: [{ columns: names, predicates: [], status: 'allow' }],
      metadata: { ...allow, columns: names, parameters: object.parameters ?? {} },
      hybrid: { metadata: 'lf', storage: object.registration === 'lf' ? 'lf' : 'iam', evidence: [] }
    }]
  }))
  for (const [id, patch] of Object.entries(changes.entries ?? {})) Object.assign(entries.get(id), patch)
  const snapshot = {
    resources, principals: [changes.principal ?? principal, { id: 'job', type: 'iamRole', account: 'B' }],
    locations: changes.locations ?? [], shares: changes.shares ?? [],
    completeness: { resources: 'complete', locations: 'complete', shares: 'complete' }
  }
  const api = {
    entries, entry: id => entries.get(id),
    permission: (id, action, options = {}) => {
      const key = [id, action, options.grantable && 'grantable'].filter(Boolean).join(':')
      return changes.permissions?.[key] ?? (entries.has(id) ? allow : deny)
    },
    rows: id => ({ columns: Object.fromEntries((entries.get(id)?.metadata.columns ?? []).map(name => [name, allow])), samples: [], rls: { status: changes.rls?.[id] ?? 'absent' }, evidence: [] }),
    arn: object => object.id,
    iam: input => changes.iam?.(input) ?? allow
  }
  return evaluateOperation(snapshot, changes.principal ?? principal, operation, api, { region: Object.hasOwn(changes, 'region') ? changes.region : region })
}

const step = (result, id) => result.steps.find(item => item.id === id)?.status

test('T20 GetTable requires IAM on each ancestor, and T05 exposes the trimmed metadata', () => {
  const entries = { t: { metadata: { ...allow, columns: ['id'], parameters: { 'avro.schema.literal': '{"fields":["id","secret"]}' } } } }
  const blocked = scenario({ type: 'GetTable', targetId: 't' }, {
    entries, iam: request => request.action === 'glue:GetTable' && request.resource === 'c' ? deny : allow
  })
  assert.equal(blocked.status, 'deny')
  const result = scenario({ type: 'GetTable', targetId: 't' }, { entries })
  assert.equal(result.status, 'allow')
  assert.deepEqual(result.metadata.columns, ['id'])
  assert.match(result.metadata.parameters['avro.schema.literal'], /secret/)
  assert.equal(result.metadata.parameters['spark.sql.sources.schema.part.0'], undefined)
})

test('T33 DeleteTable acts on the link; UpdateTable needs both link and target permissions', () => {
  const link = resource('l', 'tableLink', 'd', { targetId: 't' })
  const resources = [catalog, database, table, link]
  const entries = { l: { metadata: deny } }
  const deleted = scenario({ type: 'DeleteTable', targetId: 'l' }, {
    resources, entries, iam: request => request.resource === 't' ? deny : allow
  })
  assert.equal(deleted.status, 'allow')
  assert.equal(deleted.targetId, 'l')
  assert.equal(scenario({ type: 'UpdateTable', targetId: 'l' }, { resources, entries }).status, 'deny')
  const updated = scenario({ type: 'UpdateTable', targetId: 'l' }, { resources })
  assert.equal(updated.status, 'allow')
  assert.equal(updated.targetId, 't')
  const databaseLink = resource('dl', 'databaseLink', 'c', { targetId: 'd' })
  assert.equal(scenario({ type: 'UpdateTable', targetId: 'l', databaseId: 'dl' }, {
    resources: [...resources, databaseLink]
  }).status, 'deny')
  const fallback = scenario({ type: 'GetDatabase', targetId: 'dl' }, {
    resources: [...resources, databaseLink], entries: { d: { metadata: deny } }
  })
  assert.equal(fallback.status, 'allow')
  assert.equal(fallback.targetId, 'dl')
})

test('T33 DeleteDatabase checks UDF IAM descendants for the real database', () => {
  const udf = resource('f', 'udf', 'd')
  const link = resource('dl', 'databaseLink', 'c', { targetId: 'd' })
  const changes = { resources: [catalog, database, table, udf, link], iam: request => request.resource === 'f' ? deny : allow }
  assert.equal(scenario({ type: 'DeleteDatabase', targetId: 'd' }, changes).status, 'deny')
  assert.equal(scenario({ type: 'DeleteDatabase', targetId: 'dl' }, changes).status, 'allow')
})

test('T41 list scope precedes link traversal and SearchTables FEDERATED exposes both sources', () => {
  const otherCatalog = resource('foreign-catalog', 'catalog', undefined, { account: 'A' })
  const foreign = resource('shared', 'database', otherCatalog.id, { account: 'A', shared: true })
  const federated = resource('fed', 'database', otherCatalog.id, { account: 'A', federation: 'redshiftDatashare', shared: true })
  const other = resource('other', 'table', 'shared', { account: 'A', shared: true })
  const link = resource('l', 'tableLink', 'd', { targetId: 'other' })
  const changes = { resources: [catalog, database, table, otherCatalog, foreign, federated, other, link] }
  const list = (type, resourceShareType) => scenario({ type, resourceShareType }, changes)
  assert.deepEqual(list('GetDatabases', 'FOREIGN').items.map(item => item.id), ['shared', 'fed'])
  assert.deepEqual(list('GetDatabases', 'FEDERATED').items.map(item => item.id), ['fed'])
  assert.deepEqual(list('GetDatabases', 'ALL').items.map(item => item.id), ['d', 'shared', 'fed'])
  assert.deepEqual(list('SearchTables', 'FOREIGN').items.map(item => item.id), ['other'])
  assert.deepEqual(list('SearchTables', 'ALL').items.map(item => item.id), ['t', 'other', 'l'])
  assert.equal(list('SearchTables', 'ALL').items.at(-1).targetId, 'l')
  const unsupported = list('SearchTables', 'FEDERATED')
  assert.equal(unsupported.status, 'unknown')
  assert.equal(unsupported.evidence.flatMap(item => item.sources ?? []).filter(source => source.quote).length, 2)
})

test('T32 current Catalog setting does not undo target encryption and delegation uses its Glue role', () => {
  const foreign = resource('t', 'table', 'd', { ...table, account: 'A', encryption: { type: 'awsGlue' } })
  const delegated = { ...foreign, encryption: { type: 'customer', keyArn: 'key', mode: 'delegated', roleId: 'job', trust: true, crossAccount: true } }
  const iam = input => input.action === 'kms:Decrypt' && input.principalId !== 'job' ? deny : allow
  const evaluate = object => scenario({ type: 'GetTable', targetId: 't' }, { resources: [catalog, database, object], iam })
  assert.equal(evaluate(foreign).status, 'deny')
  assert.equal(evaluate({ ...foreign, encryption: { type: 'none' } }).status, 'allow')
  assert.equal(evaluate(delegated).status, 'allow')
  assert.equal(evaluate({ ...delegated, encryption: { ...delegated.encryption, crossAccount: undefined } }).status, 'unknown')
  assert.equal(evaluate({ ...delegated, encryption: { ...delegated.encryption, mode: 'direct' } }).status, 'deny')
})

test('T21 and T40 P2-2 ordinary table creation checks location and datashare blocks creation', () => {
  const located = { ...database, location: 's3://example/database' }
  const locations = [
    { id: 'data', prefix: located.location, mode: 'lf' },
    { id: 'private', prefix: 's3://example/private', mode: 'lf' }
  ]
  const changes = {
    resources: [catalog, located, table], locations,
    permissions: { 'private:DATA_LOCATION_ACCESS': deny }
  }
  const create = path => ({ type: 'CreateTable', targetId: 'd', path })
  assert.equal(scenario(create(located.location + '/new'), changes).status, 'allow')
  assert.equal(scenario(create('s3://example/private/new'), changes).status, 'deny')
  const federated = { ...located, federation: 'redshiftDatashare' }
  assert.equal(scenario(create(located.location + '/new'), {
    ...changes, resources: [catalog, federated, table]
  }).status, 'deny')
})

const athena = {
  type: 'AthenaSelect', targetId: 't', columns: ['id'], workgroupMode: 'iam',
  workgroupArn: 'workgroup', resultMode: 'managed', evidence: { resultConfiguration: 'allow' }
}
test('T27 Athena reports source column eligibility separately from execution prerequisites', () => {
  const entries = { t: { metadata: { ...allow, columns: ['id'], parameters: {} } } }
  const changes = { entries, iam: request => request.action === 'athena:StartQueryExecution' ? deny : allow }
  const blocked = scenario(athena, changes)
  assert.equal(step(blocked, 'source'), 'allow')
  assert.equal(blocked.status, 'deny')
  assert.equal(step(scenario({ ...athena, conditionColumns: ['secret'] }, { entries }), 'source'), 'deny')
  assert.equal(scenario({ ...athena, resultMode: undefined, evidence: {} }, { entries }).status, 'unknown')
  assert.equal(scenario(athena, { entries }).status, 'allow')
})

test('T27 default database and external Catalog checks do not invalidate source authorization', () => {
  const object = { ...table, registration: 'lf' }
  const changes = { resources: [catalog, database, object], iam: request => request.action === 'athena:GetDataCatalog' ? deny : allow }
  const operation = { ...athena, defaultDatabaseId: 'd', externalCatalogArn: 'external' }
  const result = scenario(operation, changes)
  assert.equal(step(result, 'source'), 'allow')
  assert.equal(step(result, 'externalCatalog'), 'deny')
  assert.equal(step(scenario(operation, { ...changes, entries: { d: { metadata: deny } } }), 'defaultDatabase'), 'deny')
})

test('T37 additional Identity Center workgroup gates apply to the appropriate mode', () => {
  const operation = {
    ...athena, workgroupMode: 'identityCenter', propagationPrincipalId: 'p', resultMode: 's3',
    evidence: {
      applicationAssignment: 'deny', identityPropagation: 'allow', identityCenterIntegration: 'allow',
      identityCenterEntrypoint: 'allow', identityCenterServiceRole: 'allow', resultAccessGrants: 'deny'
    }
  }
  assert.equal(step(scenario(operation), 'applicationAssignment'), 'deny')
  const evidence = { ...operation.evidence, applicationAssignment: 'allow' }
  assert.equal(step(scenario({ ...operation, evidence }), 'resultAccessGrants'), 'deny')
  delete evidence.resultAccessGrants
  assert.equal(step(scenario({ ...operation, evidence }), 'resultAccessGrants'), 'unknown')
  assert.equal(scenario({ ...operation, evidence: { ...evidence, resultAccessGrants: 'allow' } }).status, 'allow')
})

test('T24 Glue checks its job role for GetDataAccess and Athena checks the querying identity', () => {
  const object = { ...table, registration: 'lf' }
  const iam = request => request.action === 'lakeformation:GetDataAccess' && request.principalId !== 'p' ? deny : allow
  const changes = { resources: [catalog, database, object], iam }
  const glue = scenario({ type: 'GlueSparkSelect', targetId: 't', executionPrincipalId: 'job' }, changes)
  assert.equal(step(glue, 'getDataAccess'), 'deny')
  assert.equal(step(scenario(athena, changes), 'getDataAccess'), 'allow')
})

test('T24 file vending grants READ or READWRITE independently of caller S3 IAM and rejects partial scope', () => {
  const locations = [{ id: 'loc', prefix: table.location, mode: 'lf', ownerRegistered: true, registrationRoleId: 'job', roleTrust: true, encrypted: false }]
  const resources = [catalog, database, { ...table, registration: 'lf', format: 'hive' }]
  const iam = input => input.action === 's3:GetObject' && input.principalId === 'p' ? deny : allow
  const changes = { resources, locations, iam }
  const operation = { type: 'GetTemporaryDataLocationCredentials', path: table.location + '/file', evidence: { fta: 'allow' } }
  assert.equal(scenario({ type: 'S3GetObject', path: operation.path, encrypted: false }, changes).status, 'deny')
  assert.equal(scenario(operation, changes).credential, 'READ')
  const select = (names, predicates, superPermission = false) => [{ columns: names, predicates, status: 'allow', super: superPermission }]
  assert.equal(scenario(operation, { ...changes, entries: { t: { select: select(['id', 'secret'], [], true) } } }).credential, 'READWRITE')
  assert.equal(scenario(operation, { ...changes, entries: { t: { select: select(['id'], []) } } }).status, 'deny')
  assert.equal(scenario(operation, { ...changes, entries: { t: { select: select(['id', 'secret'], ["id = 1"]) } } }).status, 'deny')
  assert.equal(scenario(operation, { ...changes, locations: [{ ...locations[0], ownerRegistered: false }] }).status, 'deny')
  assert.equal(scenario(operation, { ...changes, locations: [{ ...locations[0], ownerRegistered: undefined }] }).status, 'unknown')
  const duplicate = { ...resources.at(-1), id: 'duplicate' }
  assert.equal(scenario(operation, { ...changes, resources: [...resources, duplicate] }).status, 'deny')
})

test('T24 EMR does not conflate file vending with final file access', () => {
  const operation = {
    type: 'EmrS3GetObject', path: table.location + '/file', executionPrincipalId: 'job',
    lakeFormationPlugin: true, encrypted: false, evidence: { s3AccessGrants: 'notApplicable' }
  }
  const location = { id: 'loc', prefix: table.location, mode: 'lf', ownerRegistered: false }
  const changes = { resources: [catalog, database, { ...table, registration: 'lf', format: 'hive' }], locations: [location] }
  assert.equal(scenario(operation, changes).status, 'deny')
  const fallback = scenario({ ...operation, fallbackToIam: true }, changes)
  assert.equal(fallback.vending.status, 'deny')
  assert.equal(fallback.status, 'allow')
  assert.equal(scenario({ ...operation, lakeFormationPlugin: false }, changes).vending.status, 'notApplicable')
})

test('T38 P2-5 the root Catalog grant is required along with every key/value', () => {
  const subcatalog = resource('sub', 'catalog', 'c')
  const tag = resource('tag', 'lfTag', 'c', { key: 'dept', values: ['sales'] })
  const operation = { type: 'CreateLFTagExpression', catalogId: 'sub', expression: { dept: ['sales'] } }
  const changes = { resources: [catalog, subcatalog, tag] }
  assert.equal(scenario(operation, changes).status, 'allow')
  assert.equal(scenario(operation, { ...changes, permissions: { 'c:CREATE_LF_TAG_EXPRESSION': deny } }).status, 'deny')
  assert.equal(scenario(operation, { ...changes, permissions: { 'tag:GRANT_WITH_LF_TAG_EXPRESSION': deny } }).status, 'deny')
})

test('T38 and T43 P2-6 every reference table needs registration, GetTable and grantable SELECT', () => {
  const policy = resource('policy', 'rlsPolicy', 'c')
  const ref = { ...table, registration: 'lf' }
  const operation = { type: 'UpdateRLSPolicy', targetId: 'policy', references: ['t'] }
  const changes = { resources: [catalog, database, ref, policy] }
  assert.equal(scenario(operation, changes).status, 'allow')
  assert.equal(scenario(operation, { ...changes, permissions: { 't:SELECT:grantable': deny } }).status, 'deny')
  assert.equal(scenario(operation, { ...changes, iam: input => input.action === 'glue:GetTable' ? deny : allow }).status, 'deny')
  assert.equal(scenario(operation, { ...changes, resources: [catalog, database, table, policy] }).status, 'deny')
  assert.equal(scenario({ ...operation, references: ['unspecified'] }, changes).status, 'unknown')
})

test('T38 policy metadata and policy attachments have different LF checks', () => {
  const policy = resource('policy', 'rlsPolicy', 'c')
  const changes = { resources: [catalog, database, table, policy], permissions: { 't:ALL:grantable': deny } }
  assert.equal(scenario({ type: 'ListRLSPolicies', targetId: 'policy' }, changes).status, 'allow')
  assert.equal(scenario({ type: 'ListRLSPolicyAttachments', targetId: 'policy', tableId: 't' }, changes).status, 'deny')
  assert.equal(scenario({ type: 'AttachRLSPolicy', targetId: 'policy', tableId: 't' }, { ...changes, permissions: {} }).status, 'allow')
})

test('T44 P2-1 ordinary cross-account views require all underlying shares and same-name links', () => {
  const base = { ...table, account: 'A' }
  const view = resource('v', 'view', 'd', {
    columns, account: 'A', viewType: 'athena', viewRangeKnown: true,
    baseTables: [{ tableId: 't', columns: ['id'], linkId: 'tl', shared: true }]
  })
  const viewLink = resource('vl', 'tableLink', 'd', { name: 'v', targetId: 'v' })
  const tableLink = resource('tl', 'tableLink', 'd', { name: 't', targetId: 't' })
  const execute = (object, link) => scenario({ ...athena, targetId: 'vl' }, {
    resources: [catalog, database, base, object, viewLink, link]
  })
  assert.equal(step(execute(view, tableLink), 'source'), 'allow')
  assert.equal(step(execute(view, { ...tableLink, name: 'different' }), 'source'), 'deny')
  assert.equal(step(execute({ ...view, baseTables: [{ ...view.baseTables[0], shared: false }] }, tableLink), 'source'), 'deny')
})

test('T45 Glue Spark FGAC applies the same-name link requirement independently of Glue metadata', () => {
  const shared = { ...table, account: 'A' }
  const link = resource('local', 'tableLink', 'd', { name: 'different', targetId: 't' })
  const operation = { type: 'GlueSparkSelect', targetId: 't', mode: 'fgac', executionPrincipalId: 'job' }
  assert.equal(step(scenario(operation, { resources: [catalog, database, shared, link] }), 'engineLink'), 'deny')
  assert.equal(step(scenario(operation, { resources: [catalog, database, shared, { ...link, name: 't' }] }), 'engineLink'), 'allow')
  assert.equal(scenario({ type: 'GetTable', targetId: 't' }, { resources: [catalog, database, shared] }).status, 'allow')
})

test('T36 P2-4 EMR governed UDF execution requires independent transport and execution evidence', () => {
  const udf = resource('f', 'udf', 'd', { account: 'A', governanceMode: 'LAKE_FORMATION' })
  const changes = { resources: [catalog, database, table, udf] }
  const operation = {
    type: 'ExecuteUDF', targetId: 'f', engine: 'emrServerless', mode: 'fgac', engineVersion: '7.14.0',
    executionPrincipalId: 'job', evidence: { udfDeclared: 'allow', udfExecute: 'allow' }
  }
  assert.equal(scenario(operation, changes).status, 'unknown')
  assert.equal(scenario({ ...operation, shareMechanism: 'ram' }, changes).status, 'deny')
  assert.equal(scenario({ ...operation, shareMechanism: 'emr', evidence: { ...operation.evidence, udfArtifact: 'allow' } }, changes).status, 'allow')
})

test('T17 GetTable on the IAM hybrid pathway returns the full metadata', () => {
  const parameters = { 'spark.sql.sources.schema.part.0': '{"fields":["id","secret"]}' }
  const item = { ...table, parameters }
  const result = scenario({ type: 'GetTable', targetId: 't' }, {
    resources: [catalog, database, item],
    entries: { t: {
      metadata: { ...allow, columns: ['id'], parameters: {} },
      hybrid: { metadata: 'iam', storage: 'iam', evidence: [] }
    } }
  })
  assert.equal(result.status, 'allow')
  assert.deepEqual(result.metadata.columns, ['id', 'secret'])
  assert.deepEqual(result.metadata.parameters, parameters)
})

test('T21 a location grant on a registered parent covers nested registered paths', () => {
  const locations = [
    { id: 'parent', prefix: 's3://example/root', mode: 'lf' },
    { id: 'nested', prefix: 's3://example/root/nested', mode: 'lf' }
  ]
  const result = scenario({ type: 'CreateTable', targetId: 'd', path: 's3://example/root/nested/new' }, {
    locations, permissions: { 'parent:DATA_LOCATION_ACCESS': allow, 'nested:DATA_LOCATION_ACCESS': deny }
  })
  assert.equal(result.status, 'allow')
})

test('T33 SAML cannot delete a resource link, and a query cannot ignore an unresolved link parameter', () => {
  const link = resource('l', 'tableLink', 'd', { targetId: 't' })
  const resources = [catalog, database, table, link]
  assert.equal(scenario({ type: 'DeleteTable', targetId: 'l' }, { resources, principal: { ...principal, type: 'saml' } }).status, 'deny')
  assert.equal(scenario({ ...athena, linkId: 'missing' }, { resources }).status, 'unknown')
})

test('T38 LF-Tag expression validates every granted value in an entry', () => {
  const tag = resource('tag', 'lfTag', 'c', { key: 'dept', values: ['sales', 'legal'] })
  const changes = {
    resources: [catalog, tag],
    entries: { tag: {
      missing: deny,
      paths: [{ action: 'GRANT_WITH_LF_TAG_EXPRESSION', grant: { tagValues: ['sales'] }, decision: allow }]
    } }
  }
  const operation = { type: 'CreateLFTagExpression', catalogId: 'c', expression: { dept: ['legal'] } }
  assert.equal(scenario(operation, changes).status, 'deny')
  assert.equal(scenario({ ...operation, expression: { dept: ['sales'] } }, changes).status, 'allow')
})

test('T40 lifecycle-deleted table is not authorized for query or metadata', () => {
  const item = { ...table, lifecycle: 'deleted' }
  const changes = { resources: [catalog, database, item] }
  assert.equal(scenario(athena, changes).status, 'deny')
  assert.equal(scenario({ type: 'GetTable', targetId: 't' }, changes).status, 'deny')
})

test('T27 known default database requirement cannot be bypassed by explicit unknown ID', () => {
  const item = { ...table, registration: 'lf' }
  const defaultDatabase = resource('default', 'database', 'c')
  assert.equal(step(scenario({ ...athena, defaultDatabaseId: 'unresolved' }, {
    resources: [catalog, database, item, defaultDatabase]
  }), 'defaultDatabase'), 'unknown')
})

test('T24 direct S3 checks write IAM and preserves an exact object key ending with slash', () => {
  const result = scenario({ type: 'S3PutObject', path: 's3://example/folder/', encrypted: false }, {
    iam: request => request.resource === 'arn:aws:s3:::example/folder/' && request.action === 's3:PutObject' ? allow : deny
  })
  assert.equal(result.status, 'allow')
})

test('T24 a consumer SUPER grant cannot bypass a producer RLS attachment for path credentials', () => {
  const shared = { ...table, account: 'A', registration: 'lf', format: 'hive' }
  const link = resource('link', 'tableLink', 'd', { targetId: 't' })
  const location = { id: 'loc', prefix: table.location, mode: 'lf', ownerRegistered: true, roleTrust: true, registrationRoleId: 'job', encrypted: false }
  const operation = { type: 'GetTemporaryDataLocationCredentials', targetId: 'link', path: table.location, fta: true }
  const settings = {
    resources: [catalog, database, shared, link], locations: [location],
    entries: { t: { select: [{ columns: ['id', 'secret'], predicates: [], status: 'allow', super: true }] } }
  }
  assert.equal(scenario(operation, { ...settings, rls: { t: 'active' } }).status, 'deny')
  assert.equal(scenario(operation, { ...settings, rls: { t: 'unknown' } }).status, 'unknown')
  assert.equal(scenario(operation, settings).credential, 'READWRITE')
})

test('T24 potentially applicable RLS keeps unconfirmed Athena query planning uncertain', () => {
  const object = { ...table, registration: 'lf' }
  const result = scenario(athena, { resources: [catalog, database, object], rls: { t: 'unknown' } })
  assert.equal(step(result, 'queryPlanning'), 'unknown')
  assert.equal(step(result, 'source'), 'allow')
})

test('T38 expression creation uses LF-Tag vocabulary records and value-scoped grants through the real simulator', () => {
  const snapshot = {
    schemaVersion: 1, resources: [catalog], principals: [principal],
    lfTags: [{ id: 'tag', catalogId: 'c', key: 'dept', values: ['sales', 'legal'] }],
    grants: [
      { id: 'create', selector: { type: 'named', resourceId: 'c' }, principalId: 'p', permissions: ['CREATE_LF_TAG_EXPRESSION'] },
      { id: 'value', selector: { type: 'named', resourceId: 'tag' }, principalId: 'p',
        permissions: ['GRANT_WITH_LF_TAG_EXPRESSION'], tagValues: ['sales'] }
    ],
    iam: [{ id: 'iam', principalId: 'p', action: 'lakeformation:CreateLFTagExpression', resource: '*', status: 'allow' }],
    completeness: { grants: 'complete', resources: 'complete' }
  }
  const decision = value => simulate(snapshot, { principalId: 'p', region, operation: {
    type: 'CreateLFTagExpression', catalogId: 'c', expression: { dept: [value] }
  } }).operation.status
  assert.equal(decision('sales'), 'allow')
  assert.equal(decision('legal'), 'deny')
})

test('T38 full data lake administrator may manage local RLS policy attachments with request IAM', () => {
  const policy = resource('policy', 'rlsPolicy', 'c')
  const snapshot = {
    schemaVersion: 1, resources: [catalog, database, table, policy], principals: [{ ...principal, admin: 'full' }],
    grants: [], iam: [{ id: 'iam', principalId: 'p', action: 'lakeformation:AttachRLSPolicy', resource: '*', status: 'allow' }],
    completeness: { grants: 'complete', resources: 'complete' }
  }
  const result = simulate(snapshot, { principalId: 'p', region, operation: { type: 'AttachRLSPolicy', targetId: 'policy', tableId: 't' } })
  assert.equal(result.operation.status, 'allow')
  assert.equal(result.resources.find(item => item.resource.id === 't').permissions.SELECT.status, 'deny')
})

test('T43 P2-6 subquery dependencies must match a nonempty list of resolved references', () => {
  const policy = resource('policy', 'rlsPolicy', 'c')
  const required = { ...table, registration: 'lf' }
  const unrelated = { ...required, id: 'other', name: 'other' }
  const changes = { resources: [catalog, database, required, unrelated, policy] }
  const operation = {
    type: 'UpdateRLSPolicy', targetId: 'policy', predicate: 'EXISTS (SELECT 1 FROM d.t)',
    evidence: { referenceTables: 'allow' }
  }
  assert.equal(scenario({ ...operation, references: [] }, changes).status, 'unknown')
  assert.equal(scenario({ ...operation, references: ['other'] }, changes).status, 'unknown')
  assert.equal(scenario({ ...operation, references: ['t'] }, changes).status, 'allow')
  assert.equal(scenario({ ...operation, references: ['t'] }, {
    ...changes, permissions: { 't:SELECT:grantable': deny }
  }).status, 'deny')
  const join = { ...operation, predicate: 'EXISTS (SELECT 1 FROM D.T a JOIN D.OTHER b ON a.id = b.id)' }
  assert.equal(scenario({ ...join, references: ['t'] }, changes).status, 'unknown')
  assert.equal(scenario({ ...join, references: ['t', 'other'] }, changes).status, 'allow')
})

test('T24 notApplicable cannot bypass the FTA prerequisite for file credentials', () => {
  const location = { id: 'loc', prefix: table.location, mode: 'lf', ownerRegistered: true, roleTrust: true, registrationRoleId: 'job', encrypted: false }
  const result = scenario({
    type: 'GetTemporaryDataLocationCredentials', path: table.location, evidence: { fta: 'notApplicable' }
  }, { resources: [catalog, database, { ...table, registration: 'lf', format: 'hive' }], locations: [location] })
  assert.equal(step(result, 'fta'), 'unknown')
  assert.equal(result.status, 'unknown')
  assert.equal(result.credential, undefined)
})

test('T20 declared Catalog still requires its IAM check when a database omits its parent ID', () => {
  const syntheticCatalog = { ...catalog, account: '111122223333' }
  const syntheticDatabase = { ...database, account: syntheticCatalog.account, parentId: undefined }
  const syntheticTable = { ...table, account: syntheticCatalog.account, catalogId: 'c' }
  const resources = [syntheticCatalog, syntheticDatabase, syntheticTable]
  const prefix = 'arn:aws:glue:' + region + ':' + syntheticCatalog.account + ':'
  const snapshot = {
    schemaVersion: 1, resources, principals: [{ ...principal, account: syntheticCatalog.account }],
    grants: [{ id: 'read', selector: { type: 'named', resourceId: 't' }, principalId: 'p', permissions: ['SELECT'] }],
    iam: [
      { id: 'table', resource: prefix + 'table/d/t', status: 'allow' },
      { id: 'database', resource: prefix + 'database/d', status: 'allow' },
      { id: 'catalog', resource: prefix + 'catalog', status: 'deny' }
    ].map(record => ({ ...record, principalId: 'p', action: 'glue:GetTable' })),
    completeness: { grants: 'complete', resources: 'complete' }
  }
  const operation = { type: 'GetTable', targetId: 't' }
  const decide = () => simulate(snapshot, { principalId: 'p', region, operation }).operation.status
  assert.equal(decide(), 'deny')
  snapshot.iam.at(-1).status = 'allow'
  assert.equal(decide(), 'allow')
  delete syntheticTable.catalogId
  assert.equal(decide(), 'unknown')
})

test('T38 P2-5 root Catalog cannot be inferred across multiple regions', () => {
  const other = resource('another', 'catalog', undefined, { region: 'us-west-2' })
  const tag = resource('tag', 'lfTag', 'c', { key: 'dept', values: ['sales'] })
  const result = scenario({ type: 'CreateLFTagExpression', expression: { dept: ['sales'] } }, {
    region: null, resources: [catalog, other, tag]
  })
  assert.equal(step(result, 'rootCatalog'), 'unknown')
  assert.equal(result.status, 'unknown')
})

test('T16 a cross-account grant requires request RAM readiness for recipient ARN and expression Catalog', () => {
  const recipient = { id: 'other', arn: 'arn:aws:iam::222233334444:role/Consumer', account: '222233334444', type: 'iamRole' }
  const snapshot = {
    schemaVersion: 1, resources: [catalog, database, { ...table, tags: { dept: 'sales' } }],
    principals: [{ ...principal, admin: 'full' }, recipient],
    expressions: [{ id: 'expression', catalogId: 'c', expression: { dept: ['sales'] } }],
    grants: [], iam: [{ id: 'iam', principalId: 'p', action: 'lakeformation:GrantPermissions', resource: '*', status: 'allow' }],
    completeness: { grants: 'complete', resources: 'complete' }
  }
  const selectors = [
    { type: 'named', resourceId: 't' },
    { type: 'tagPolicy', resourceType: 'table', expressionId: 'expression' }
  ]
  for (const selector of selectors) {
    const operation = {
      type: 'GrantPermissions', producerVersion: 4, consumerVersion: 4, ramReady: false,
      grant: { principalId: recipient.arn, selector, permissions: ['SELECT'] }
    }
    const blocked = simulate(snapshot, { principalId: 'p', region, operation }).operation
    assert.equal(step(blocked, 'grant'), 'allow')
    assert.equal(step(blocked, 'grantRam'), 'deny')
    assert.equal(blocked.status, 'deny')
    assert.equal(simulate(snapshot, {
      principalId: 'p', region, operation: { ...operation, ramReady: true }
    }).operation.status, 'allow')
  }
})
