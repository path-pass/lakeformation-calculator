import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateOperation } from '../site/operations.mjs'
import { simulate } from '../site/simulator.mjs'
import { parseSnapshot } from '../site/snapshot.mjs'
import { resourceArn } from '../site/iam.mjs'
import { demoQuery, demoSnapshot } from '../site/demo.mjs'

const principal = { id: 'p', type: 'iamRole', account: 'B' }
const region = 'us-east-1'
const columns = [{ name: 'id', type: 'int' }, { name: 'secret', type: 'string' }]
const imported = snapshot => parseSnapshot(JSON.stringify(snapshot))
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

test('T40 P2-2 CreateTable is denied in a datashare database reached through a link or mapped by its Catalog', () => {
  const link = resource('dl', 'databaseLink', 'c', { targetId: 'd' })
  const federation = 'redshiftDatashare'
  const create = (targetId, root = catalog, target = database) => scenario({ type: 'CreateTable', targetId, path: 's3://example/new' }, {
    resources: [root, target, table, link]
  }).status
  assert.equal(create('d'), 'allow')
  assert.equal(create('dl'), 'allow')
  assert.equal(create('dl', catalog, { ...database, federation }), 'deny')
  assert.equal(create('d', { ...catalog, federation }), 'deny')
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
  const defaultDatabase = resource('default', 'database', 'c')
  const changes = { resources: [catalog, database, object, defaultDatabase], iam: request => request.action === 'athena:GetDataCatalog' ? deny : allow }
  const operation = { ...athena, defaultDatabaseId: defaultDatabase.id, externalCatalogArn: 'external' }
  const result = scenario(operation, changes)
  assert.equal(step(result, 'source'), 'allow')
  assert.equal(step(result, 'externalCatalog'), 'deny')
  assert.equal(step(scenario(operation, { ...changes, entries: { default: { metadata: deny } } }), 'defaultDatabase'), 'deny')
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
    lakeFormationPlugin: true, engineVersion: '7.13.0', encrypted: false, evidence: { s3AccessGrants: 'notApplicable' }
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

test('T38 P2-5 a grant only on a child Catalog cannot save an expression in the full simulator', () => {
  const create = { id: 'create', principalId: 'p', permissions: ['CREATE_LF_TAG_EXPRESSION'] }
  const snapshot = {
    schemaVersion: 1, resources: [catalog, resource('sub', 'catalog', 'c')], principals: [principal],
    lfTags: [{ id: 'tag', name: 'dept', account: 'B', region, catalogId: 'c', key: 'dept', values: ['sales'] }],
    iam: [{ id: 'iam', principalId: 'p', action: 'lakeformation:CreateLFTagExpression', resource: '*', status: 'allow' }],
    completeness: { grants: 'complete', resources: 'complete' }
  }
  const decide = (grantedOn, catalogId) => simulate(imported({ ...snapshot, grants: [
    { ...create, selector: { type: 'named', resourceId: grantedOn } },
    { ...create, id: 'value', selector: { type: 'named', resourceId: 'tag' }, permissions: ['GRANT_WITH_LF_TAG_EXPRESSION'] }
  ] }), { principalId: 'p', region, operation: { type: 'CreateLFTagExpression', catalogId, expression: { dept: ['sales'] } } }).operation.status
  for (const requested of ['sub', 'c', undefined]) {
    assert.equal(decide('sub', requested), 'deny')
    assert.equal(decide('c', requested), 'allow')
  }
})

test('T38 P2-5 the root Catalog of another account cannot supply the permission', () => {
  const foreign = resource('foreign', 'catalog', undefined, { account: 'A' })
  const tag = resource('tag', 'lfTag', 'foreign', { account: 'A', key: 'dept', values: ['sales'] })
  const result = scenario({ type: 'CreateLFTagExpression', catalogId: 'foreign', expression: { dept: ['sales'] } }, {
    resources: [catalog, foreign, tag]
  })
  assert.equal(step(result, 'rootCatalog'), 'deny')
})

test('T38 P2-5 a full administrator of the root Catalog account needs no grant to create an expression', () => {
  const iam = { id: 'iam', principalId: 'p', action: 'lakeformation:CreateLFTagExpression', resource: '*', status: 'allow' }
  const tag = { id: 'tag', name: 'dept', account: 'B', region, catalogId: 'c', key: 'dept', values: ['sales'] }
  const create = (fields, { expression = { dept: ['sales'] }, root = catalog, ...changes } = {}) => simulate(imported({
    schemaVersion: 1, resources: [root, resource('sub', 'catalog', 'c')], principals: [{ ...principal, ...fields }], grants: [], iam: [iam],
    lfTags: [tag], completeness: { grants: 'complete', resources: 'complete', iam: 'complete' }, ...changes
  }), { principalId: 'p', region, operation: { type: 'CreateLFTagExpression', catalogId: root.deleted ? 'c' : 'sub', expression } }).operation
  const full = { admin: 'full' }
  const result = create(full)
  assert.equal(result.status, 'allow')
  assert.ok(result.steps.find(item => item.id === 'rootCatalog').evidence.some(item => item.code === 'operation.expressionAdmin'))
  for (const fields of [{}, { admin: 'readOnly' }, { ...full, account: 'A' }]) assert.equal(create(fields).status, 'deny')
  for (const expression of [{ dept: ['hr'] }, { dept: ['sales', 'hr'] }, { team: ['sales'] }]) assert.equal(create(full, { expression }).status, 'deny')
  assert.notEqual(create(full, { iam: [] }).status, 'allow')
  assert.equal(create(full, { iam: [{ ...iam, status: 'deny' }] }).status, 'deny')
  const gone = { ...tag, id: 'gone', deleted: true }
  assert.equal(create(full, { lfTags: [gone] }).status, 'deny')
  assert.equal(create(full, { lfTags: [gone, tag] }).status, 'allow')
  const noRoot = create(full, { root: { ...catalog, deleted: true } })
  assert.equal(noRoot.status, 'deny')
  assert.equal(step(noRoot, 'rootCatalog'), 'deny')
})

test('T38 P2-5 a full administrator of the root Catalog account needs no grant to update or delete an expression', () => {
  const tag = { id: 'tag', name: 'dept', account: 'B', region, catalogId: 'c', key: 'dept', values: ['sales'] }
  const saved = { id: 'e', name: 'e', account: 'B', region, catalogId: 'c', expression: { dept: ['sales'] } }
  const west = resource('west', 'catalog', undefined, { region: 'us-west-2' })
  const run = (type, { fields = { admin: 'full' }, record = {}, request = {}, root = catalog, requestRegion = region, ...changes } = {}) => simulate(imported({
    schemaVersion: 1, resources: [root, resource('sub', 'catalog', 'c'), west], principals: [{ ...principal, ...fields }], grants: [], lfTags: [tag],
    expressions: [{ ...saved, ...record }], iam: [{ id: 'iam', principalId: 'p', action: 'lakeformation:' + type, resource: '*', status: 'allow' }],
    completeness: { grants: 'complete', resources: 'complete', iam: 'complete' }, ...changes
  }), { principalId: 'p', region: requestRegion, operation: { type, targetId: 'e', expression: { dept: ['sales'] }, ...request } }).operation
  for (const type of ['UpdateLFTagExpression', 'DeleteLFTagExpression']) {
    const allowed = run(type)
    assert.equal(allowed.status, 'allow')
    assert.ok(allowed.steps.find(item => item.id === 'expressionPermission').evidence.some(item => item.code === 'operation.expressionAdmin'))
    for (const changes of [{ record: { catalogId: 'sub' } }, { record: { account: undefined, region: undefined } }, { request: { catalogId: 'c' } }]) {
      assert.equal(run(type, changes).status, 'allow')
    }
    for (const changes of [
      { fields: {} }, { fields: { admin: 'readOnly' } }, { fields: { admin: 'full', account: 'A' } }, { record: { deleted: true } }, { root: { ...catalog, deleted: true } },
      { record: { account: 'A', catalogId: undefined }, request: { catalogId: 'c' } }, { record: { account: undefined, region: undefined, catalogId: undefined }, request: { catalogId: 'c' } },
      { request: { targetId: 'c' } }, { request: { catalogId: 'west' } }, { requestRegion: 'us-west-2' }
    ]) assert.equal(run(type, changes).status, 'deny', type + ' ' + JSON.stringify(changes))
    assert.equal(run(type, { iam: [] }).status, 'unknown')
    assert.equal(step(run(type, { expressions: [] }), 'expressionPermission'), 'unknown')
  }
  for (const type of ['GetLFTagExpression', 'ListLFTagExpressions']) {
    assert.ok(run(type).steps.find(item => item.id === 'expressionPermission').evidence.every(item => item.code !== 'operation.expressionAdmin'))
  }
  const update = changes => run('UpdateLFTagExpression', changes).status
  for (const expression of [{ dept: ['hr'] }, { team: ['sales'] }]) assert.equal(update({ request: { expression } }), 'deny')
  assert.equal(update({ lfTags: [{ ...tag, deleted: true }] }), 'deny')
})

test('T38 P2-5 the administrator exception for expressions applies only to plain records', () => {
  const [home, far] = ['111122223333', '222233334444']
  const inHome = (id, type, fields) => resource(id, type, 'c', { account: home, ...fields })
  const unscoped = { account: undefined, region: undefined }
  const nowhere = { catalogId: undefined }
  const [west, foreign] = [{ id: 'west', region: 'us-west-2' }, { id: 'foreign', account: far }].map(item => ({ ...resource(item.id, 'catalog'), account: home, ...item }))
  const [sub, dead] = [{}, { deleted: true }].map(fields => inHome('sub', 'catalog', fields))
  const below = { ...sub, id: 'below', name: 'below', parentId: 'sub' }
  const link = inHome('link', 'catalogLink', { targetId: 'sub' })
  const second = { ...resource('second', 'catalog'), account: home }
  const tag = { id: 'tag', name: 'dept', key: 'dept', account: home, region, catalogId: 'c', values: ['sales'] }
  const another = fields => ({ tags: [{ ...tag, id: 'another', ...fields }] })
  const [onRoot, onTag] = [['c', 'CREATE_LF_TAG_EXPRESSION'], ['tag', 'GRANT_WITH_LF_TAG_EXPRESSION']].map(([resourceId, permission]) =>
    ({ id: 'on-' + resourceId, principalId: 'p', selector: { type: 'named', resourceId }, permissions: [permission] }))
  const onExpression = { ...onRoot, id: 'on-e', selector: { type: 'named', resourceId: 'e' }, permissions: ['ALTER', 'DROP'] }
  const decide = (type, selfReference, { root, resources = [], record, tag: fields, tags = [], catalogId, grants = [], admin = 'full', known = 'complete' }) => simulate(imported({
    schemaVersion: 1, resources: [{ ...catalog, account: home, catalogId: selfReference, ...root }, ...resources], principals: [{ ...principal, account: home, admin }], grants,
    lfTags: [{ ...tag, ...fields }, ...tags], expressions: [{ id: 'e', name: 'e', account: home, region, catalogId: 'c', expression: { dept: ['sales'] }, ...record }],
    iam: [{ id: 'iam', principalId: 'p', action: 'lakeformation:' + type, resource: '*', status: 'allow' }],
    completeness: { grants: 'complete', resources: known, iam: 'complete' }
  }), { principalId: 'p', region, operation: { type, targetId: type.startsWith('Create') ? undefined : 'e', catalogId, expression: { dept: ['Sales'] } } }).operation.status
  const [create, update, remove] = ['CreateLFTagExpression', 'UpdateLFTagExpression', 'DeleteLFTagExpression']
  const check = (types, expected, scenes) => {
    for (const type of types) for (const scene of scenes) for (const selfReference of ['c', undefined]) {
      assert.equal(decide(type, selfReference, scene), expected, type + ' ' + JSON.stringify({ selfReference, ...scene }))
    }
  }

  check([create, update, remove], 'allow', [{}, { resources: [sub, below], catalogId: 'below' }, { resources: [{ ...second, deleted: true }] }, { grants: [onRoot, onExpression] }, { grants: [onTag] }])
  check([create, update, remove], 'deny', [
    { resources: [dead], catalogId: 'sub' }, { resources: [dead, below], catalogId: 'below' }, { resources: [sub, link], catalogId: 'link' },
    { resources: [second], catalogId: 'c' }
  ])
  check([update, remove], 'allow', [{ resources: [sub, below], record: { catalogId: 'below', ...unscoped } }, { record: nowhere }, { record: { ...nowhere, parentId: 'c', ...unscoped } }])
  check(['GetLFTagExpression', 'ListLFTagExpressions'], 'deny', [{ record: { ...nowhere, parentId: 'c', ...unscoped } }])
  check([remove], 'allow', [{ tag: { values: ['hr'] } }])
  check([update, remove], 'deny', [
    { record: { account: far } }, { record: { region: 'us-west-2' } }, { record: { ...nowhere, region: undefined } },
    { resources: [dead], record: { catalogId: 'sub', ...unscoped } }, { resources: [dead, below], record: { catalogId: 'below', ...unscoped } },
    { resources: [dead], record: { parentId: 'sub', ...unscoped } }, { resources: [dead], record: { parentId: 'c', catalogId: 'sub', ...unscoped } },
    { record: { catalogId: 'unseen' }, catalogId: 'c' }, { record: { parentId: 'c', catalogId: 'unseen' } }, { resources: [sub, link], record: { catalogId: 'link' } }
  ])
  check([create, update], 'allow', [
    { tag: nowhere }, { tag: { name: 'hr', key: 'DEPT' } }, { resources: [sub], tag: { catalogId: 'sub' } }, { tag: { values: ['SALES', 'hr'], tagValues: ['hr', 'sales'] } }, { tag: { values: undefined, tagValues: ['sales'] } },
    another({ deleted: true }), another({ name: 'team', key: 'team' }), another({ region: 'us-west-2', catalogId: undefined }),
    { resources: [dead, below], ...another({ account: far, catalogId: 'below' }) },
    { root: { key: 'hr', values: ['hr'] }, tag: { key: undefined, values: undefined, tagValues: ['sales'] } },
    another({ key: { toString: 'x' } }), another({ key: { toString: 'x' }, account: far, catalogId: undefined })
  ])
  for (const grants of [[], [onTag]]) {
    check([create, update], 'deny', [
      { resources: [foreign], tag: { catalogId: 'foreign' } }, { resources: [west], tag: { catalogId: 'west' } }, { tag: { catalogId: 'unseen' } },
      { resources: [sub, link], tag: { catalogId: 'link' } }, { tag: { tagValues: ['sales', 'hr'] } }, { tag: { values: ['hr'], tagValues: ['sales'] } }, { tag: { values: ['hr'] }, known: 'partial' },
      another({}), another({ values: ['hr'] }), another({ values: undefined }), another({ account: far }), another({ account: far, parentId: 'unseen' }),
      { resources: [inHome('listed', 'lfTag', { key: 'dept', values: ['sales'] })] },
      { root: { key: 'dept' }, tag: { name: 'hr', key: undefined } }, { tag: { key: ['dept'] } }, { tag: { values: ['sales', 123], tagValues: ['sales', '123'] } },
      ...[null, false, 'sales', 123, [['sales']], [{ toString: 'x' }]].flatMap(list => [{ tag: { tagValues: list } }, { tag: { values: list } }, { tag: { values: undefined, tagValues: list } }])
    ].map(scene => ({ ...scene, grants })))
    check([create, update], 'unknown', [
      { tag: { values: undefined } }, { tag: { values: undefined }, ...another({ deleted: true }) },
      { root: { values: ['sales'] }, tag: { values: undefined } }, { root: { tagValues: ['sales'] }, tag: { values: undefined } }
    ].map(scene => ({ ...scene, grants })))
  }
  for (const admin of [undefined, 'full']) {
    check([create, update], 'allow', [{ resources: [foreign], tag: { catalogId: 'foreign' } }, { resources: [second], catalogId: 'c' }, { tag: { values: undefined } }, another({ values: ['hr'] }),
      { root: { key: 'dept', values: ['sales'] }, tag: { name: 'hr', key: undefined, values: undefined } }, { tag: { values: false } }, { tag: { values: 'hr' } }]
      .map(scene => ({ ...scene, admin, grants: [onRoot, onExpression, onTag] })))
  }
})

test('T38 P2-5 a child Catalog whose parent is not in the scenario does not count as the root', () => {
  const subcatalog = resource('sub', 'catalog', 'c')
  const result = scenario({ type: 'CreateLFTagExpression', catalogId: 'sub', expression: { dept: ['sales'] } }, { resources: [subcatalog] })
  assert.equal(step(result, 'rootCatalog'), 'unknown')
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

test('T38 P2-6 proposed RLS creation and update accept only live registered base tables of the policy Catalog', () => {
  const ref = { ...table, registration: 'lf' }
  const other = { ...ref, id: 'other', name: 'other' }
  const resources = [catalog, database, resource('policy', 'rlsPolicy', 'c'), resource('c2', 'catalog'), resource('d2', 'database', 'c2')]
  for (const operation of [{ type: 'CreateRLSPolicy', catalogId: 'c' }, { type: 'UpdateRLSPolicy', targetId: 'policy' }]) {
    const check = (fields, changes) => scenario({ ...operation, references: ['t'] }, { resources: [...resources, { ...ref, ...fields }], ...changes }).status
    assert.equal(check(), 'allow')
    assert.equal(check({ registration: 'hybrid' }), 'allow')
    for (const unsuitable of [{ type: 'view' }, { type: 'tableLink' }, { deleted: true }, { account: 'A' }, { parentId: 'd2' }, { registration: 'unregistered' }]) {
      assert.equal(check(unsuitable), 'deny', operation.type + ' ' + JSON.stringify(unsuitable))
    }
    assert.equal(check({ registration: undefined, location: undefined }), 'unknown')
    assert.equal(check({}, { permissions: { 't:SELECT:grantable': deny } }), 'deny')
    assert.equal(check({}, { iam: input => input.action === 'glue:GetTable' ? deny : allow }), 'deny')
    const both = (references, changes, fields) => scenario({ ...operation, references }, { resources: [...resources, ref, { ...other, ...fields }], ...changes }).status
    assert.equal(both(['t', 'other']), 'allow')
    assert.equal(both(['t', 'other'], { permissions: { 'other:SELECT:grantable': deny } }), 'deny')
    assert.equal(both(['t', 'other'], { iam: input => input.action === 'glue:GetTable' && input.resource === 'other' ? deny : allow }), 'deny')
    assert.equal(both(['t', 'other'], {}, { registration: 'unregistered' }), 'deny')
    assert.equal(both(['t', 'unseen']), 'unknown')
    const query = (sql, references) => scenario({ ...operation, references, predicate: `EXISTS (SELECT 1 FROM ${sql})` }, { resources: [...resources, ref] }).status
    assert.equal(query('d.t'), 'unknown')
    assert.equal(query('d.t', ['t']), 'allow')
    assert.equal(query('"B".d.t', ['t']), 'allow')
    for (const sql of ['"111122223333".d.t', '"111122223333".d.t a WHERE a.id = 1', 'd.t a JOIN "111122223333".d.t b ON a.id = b.id']) {
      assert.equal(query(sql, ['t']), 'deny')
    }
    const unknownCreator = scenario({ ...operation, references: ['t'], predicate: 'EXISTS (SELECT 1 FROM "111122223333".d.t)' }, {
      resources: [...resources, ref], principal: { ...principal, account: undefined }
    })
    assert.equal(step(unknownCreator, 'referenceTables'), 'unknown')
    for (const sql of ['"awsdatacatalog".d.t', '"111122223333".t']) assert.equal(query(sql, ['t']), 'unknown')
    const [creator, ...owned] = [principal, ...resources, ref].map(item => ({ ...item, account: '444455556666' }))
    assert.equal(scenario({ ...operation, references: ['t'], predicate: 'EXISTS (SELECT 1 FROM "444455556666".d.t)' }, {
      resources: owned, principal: creator
    }).status, 'allow')
  }
})

test('T43 P2-6 a reference table the SQL does not name cannot decide an unresolved predicate', () => {
  const ref = { ...table, registration: 'lf' }
  const resources = [catalog, database, resource('policy', 'rlsPolicy', 'c'), resource('c2', 'catalog'), resource('d2', 'database', 'c2', { name: 'd' })]
  for (const operation of [{ type: 'CreateRLSPolicy', catalogId: 'c' }, { type: 'UpdateRLSPolicy', targetId: 'policy' }]) {
    const check = (sql, fields, permissions, references = ['t']) => scenario({ ...operation, predicate: `EXISTS (SELECT 1 FROM ${sql})`, references }, {
      resources: [...resources, { ...ref, id: 'other', name: 'other' }, { ...ref, ...fields }], permissions
    })
    const denied = { 't:SELECT:grantable': deny }
    for (const sql of ['d.ghost g WHERE g.n = 1', 'elsewhere.t g WHERE g.n = 1']) {
      const result = check(sql, {}, denied)
      assert.equal(result.status, 'unknown')
      assert.equal(step(result, 'referenceTables'), 'unknown')
    }
    for (const sql of ['D.T a WHERE a.ghost = 1', 'd.ghost g JOIN d.t a ON a.id = g.n']) {
      assert.equal(step(check(sql), 'policyPredicate'), 'unknown')
      assert.equal(check(sql).status, 'unknown')
      assert.equal(check(sql, {}, denied).status, 'deny')
      assert.equal(check(sql, {}, denied, ['other', 't']).status, 'deny')
      assert.equal(check(sql, { parentId: undefined }, denied).status, 'deny')
    }
    for (const unsuitable of [{ deleted: true }, { account: 'A' }, { parentId: 'd2' }]) {
      assert.equal(check('d.t a WHERE a.id = 1', unsuitable).status, 'deny')
    }
    assert.equal(check('(d.t) WHERE 1 = 1', {}, denied).status, 'deny')
  }
})

test('T38 policy metadata and policy attachments have different LF checks', () => {
  const policy = resource('policy', 'rlsPolicy', 'c', { attachmentColumns: [] })
  const changes = { resources: [catalog, database, table, policy], permissions: { 't:ALL:grantable': deny } }
  assert.equal(scenario({ type: 'ListRLSPolicies', targetId: 'policy' }, changes).status, 'allow')
  assert.equal(scenario({ type: 'ListRLSPolicyAttachments', targetId: 'policy', tableId: 't' }, changes).status, 'deny')
  assert.equal(scenario({ type: 'AttachRLSPolicy', targetId: 'policy', tableId: 't' }, { ...changes, permissions: {} }).status, 'allow')
})

test('T44 P2-1 ordinary cross-account views require all underlying shares and same-name links', () => {
  const { run, glueRead, baseLink, viewLink } = crossAccountAthena()
  const query = { targetId: viewLink.id }
  assert.equal(step(run(query), 'source'), 'allow')
  baseLink.name = 'different'
  glueRead(baseLink)
  assert.equal(step(run(query), 'source'), 'deny')
})

test('T44 P2-1 every base table of a shared ordinary view needs its own share and local same-name link', () => {
  const shared = { ...table, account: 'A' }
  const second = { ...shared, id: 't2', name: 't2' }
  const view = resource('v', 'view', 'd', {
    account: 'A', columns, viewType: 'athena', viewRangeKnown: true, baseTables: ['t', 't2'].map(tableId => ({ tableId, columns: ['id'] }))
  })
  const link = (targetId, fields) => resource(targetId + '-link', 'tableLink', 'd', { name: targetId, targetId, ...fields })
  const source = ({ links = [link('t'), link('t2')], shares = { t: allow, t2: allow }, fields } = {}) => step(scenario({ ...athena, targetId: 'v' }, {
    resources: [catalog, database, shared, second, { ...view, ...fields }, link('v'), ...links],
    entries: Object.fromEntries(Object.entries(shares).map(([id, share]) => [id, { share }]))
  }), 'source')
  assert.equal(source(), 'allow')
  assert.equal(source({ shares: { t: deny, t2: deny } }), 'deny')
  assert.equal(source({ shares: { t: allow, t2: deny } }), 'deny')
  assert.equal(source({ shares: { t: allow } }), 'unknown')
  for (const links of [[], [link('t2', { name: 'different' })], [link('t2', { account: 'A' })]]) {
    assert.equal(source({ links: [link('t'), ...links] }), 'deny')
  }
  assert.equal(source({ fields: { baseTables: [...view.baseTables, { tableId: 'unseen', columns: ['id'] }] } }), 'unknown')
  const through = linkId => source({ fields: { baseTables: [view.baseTables[0], { ...view.baseTables[1], linkId }] } })
  assert.equal(through('t2-link'), 'allow')
  assert.equal(through('t-link'), 'deny')
  const unshared = { links: [], shares: { t: deny, t2: deny } }
  assert.equal(source({ ...unshared, fields: { viewType: 'securityDefiner', definerId: 'job', definerTrust: true, engineSupported: true } }), 'allow')
  assert.equal(source({ ...unshared, fields: { account: 'B' } }), 'allow')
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

test('T36 P2-4 an unstated UDF mechanism stays uncertain and observed EXECUTE decides the EMR path', () => {
  const udf = resource('f', 'udf', 'd', { account: 'A', governanceMode: 'LAKE_FORMATION' })
  const operation = {
    type: 'ExecuteUDF', targetId: 'f', engine: 'emrServerless', mode: 'fgac', engineVersion: '7.14.0', shareMechanism: 'emr',
    executionPrincipalId: 'job', udfDeclared: true, udfArtifact: true, evidence: { udfExecute: 'allow' }
  }
  const run = (fields, execute = { status: 'unknown', evidence: [] }, target = udf) => scenario({ ...operation, ...fields }, {
    resources: [catalog, database, table, target], permissions: { 'f:EXECUTE': execute }
  })
  assert.equal(run().status, 'allow')
  assert.equal(run({ evidence: {} }).status, 'unknown')
  assert.equal(run({ evidence: { udfExecute: 'deny' } }).status, 'deny')
  assert.equal(run({ shareMechanism: undefined }).status, 'unknown')
  assert.equal(run({ engine: 'emrEc2', engineVersion: 'emr-spark-8.2.0', udfApproved: true }).status, 'allow')
  const local = run({ shareMechanism: undefined, evidence: {} }, allow, { ...udf, account: 'B' })
  assert.equal(step(local, 'udfShare'), undefined)
  assert.equal(local.status, 'allow')
})

test('T36 P2-4 EXECUTE evidence that contradicts the scenario is uncertain in the full simulator', () => {
  const [producer, consumer] = ['111122223333', '222233334444']
  const resources = [catalog, database, resource('f', 'udf', 'd', { governanceMode: 'LAKE_FORMATION' })].map(item => ({ ...item, account: producer }))
  const grant = { id: 'execute', principalId: 'job', selector: { type: 'named', resourceId: 'f' }, permissions: ['EXECUTE'], effective: true, mechanism: 'emr' }
  const run = (grants, fields, admin) => simulate({
    schemaVersion: 1, resources, grants, principals: [{ ...principal, id: 'job', account: consumer, admin, memberships: ['org'] },
      { id: consumer, type: 'account', account: consumer }, { id: 'org', type: 'organization', account: producer }],
    shares: [{ id: 'ram', status: 'accepted', mechanism: 'ram', producerAccount: producer, consumerAccount: consumer }],
    iam: resources.map(item => ({
      id: 'iam-' + item.id, principalId: 'job', action: 'glue:GetUserDefinedFunction', resource: resourceArn(item, resources), status: 'allow'
    })),
    completeness: { grants: 'complete', resources: 'complete', shares: 'complete' }
  }, { principalId: 'job', region, operation: {
    type: 'ExecuteUDF', targetId: 'f', engine: 'emrServerless', mode: 'fgac', engineVersion: '7.14.0', shareMechanism: 'emr',
    executionPrincipalId: 'job', udfDeclared: true, udfArtifact: true, evidence: { udfExecute: 'allow' }, ...fields
  } }).operation
  const throughRam = { ...grant, mechanism: undefined, shareId: 'ram' }
  const accountOnly = { ...grant, principalId: consumer, grantable: ['EXECUTE'] }
  assert.equal(run([grant]).status, 'allow')
  const mixed = { ...grant, shareId: 'ram' }
  const orphan = { ...mixed, upstreamId: 'gone' }
  for (const [grants, fields] of [[[throughRam]], [[accountOnly]], [[mixed]], [[orphan]], [[grant], { evidence: { udfExecute: 'deny' } }]]) {
    const result = run(grants, fields)
    assert.equal(result.status, 'unknown')
    assert.ok(result.steps.find(item => item.id === 'udfExecute').evidence.some(item => item.kind === 'inputConflict'))
  }
  assert.equal(run([mixed], { evidence: { udfExecute: 'deny' } }).status, 'deny')
  assert.equal(run([{ ...grant, effective: undefined }]).status, 'allow')
  assert.equal(run([throughRam], { evidence: {} }).status, 'deny')
  assert.equal(run([throughRam], { evidence: { udfExecute: 'unknown' } }).status, 'unknown')
  assert.equal(run([grant], { shareMechanism: 'ram' }).status, 'deny')
  for (const only of [accountOnly, { ...accountOnly, principalId: 'org' }]) {
    assert.equal(run([only], { evidence: {} }, 'full').status, 'unknown')
    for (const observed of ['allow', 'deny']) assert.equal(run([only], { evidence: { udfExecute: observed } }, 'full').status, observed)
  }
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
  const policy = resource('policy', 'rlsPolicy', 'c', { attachmentColumns: [] })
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
  function check(selector) {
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
  selectors.forEach(check)
  const [definition] = snapshot.expressions.splice(0)
  snapshot.resources.push(resource(definition.id, 'lfTagExpression', 'c', definition))
  check(selectors[1])
})

test('#5 P2-3 T27 Athena cannot substitute a different authorized database for default', () => {
  const snapshot = structuredClone(demoSnapshot)
  const [root] = snapshot.resources
  const wrongCatalog = { ...root, id: 'wrong-catalog', name: 'other-catalog' }
  const wrongRegion = { ...root, id: 'wrong-region', region: 'us-east-1' }
  const wrongAccount = { ...root, id: 'wrong-account', account: '222233334444' }
  const extras = [wrongCatalog, wrongRegion, wrongAccount].map(parent => ({
    ...snapshot.resources.find(item => item.id === 'default'), id: parent.id + '-default', parentId: parent.id,
    account: parent.account, region: parent.region
  }))
  snapshot.resources.push(wrongCatalog, wrongRegion, wrongAccount, ...extras)
  const check = defaultDatabaseId => simulate(snapshot, {
    ...demoQuery, operation: { ...demoQuery.operation, defaultDatabaseId }
  }).operation
  assert.equal(check('default').status, 'allow')
  for (const item of ['retail', ...extras.map(database => database.id)]) {
    const result = check(item)
    assert.equal(step(result, 'defaultDatabase'), 'deny')
    assert.equal(result.steps.find(step => step.id === 'defaultDatabase').evidence[0].kind, 'inputConflict')
  }
  snapshot.grants = snapshot.grants.filter(grant => grant.id !== 'g-default')
  assert.equal(step(check('default'), 'defaultDatabase'), 'deny')
})

test('#5 P2-4 T33 Glue checks the requested database and Catalog before using target permissions', () => {
  const otherCatalog = resource('other-catalog', 'catalog')
  const otherDb = resource('other-db', 'database', otherCatalog.id)
  const otherTable = { ...table, id: 'other-table', parentId: otherDb.id }
  const resources = [catalog, database, table, otherCatalog, otherDb, otherTable]
  for (const type of ['GetTable', 'UpdateTable', 'DeleteTable']) {
    const operation = { type, databaseId: 'd', targetId: otherTable.id }
    assert.equal(scenario(operation, { resources }).status, 'deny')
    assert.equal(scenario({ ...operation, databaseId: otherDb.id, catalogId: 'c' }, { resources }).status, 'deny')
    assert.equal(scenario({ ...operation, databaseId: otherDb.id, catalogId: otherCatalog.id }, { resources }).status, 'allow')
  }
})

function crossAccountAthena(sourceRegion = region) {
  const producer = resource('producer', 'catalog', undefined, { account: '111122223333', region: sourceRegion })
  const consumer = { ...catalog, account: '222233334444' }
  const caller = { ...principal, account: consumer.account }
  const db = { ...database, account: producer.account, region: sourceRegion, parentId: producer.id }
  const base = { ...table, account: producer.account, region: sourceRegion, parentId: db.id }
  const view = resource('v', 'view', db.id, {
    columns, account: producer.account, region: sourceRegion, viewType: 'athena', viewRangeKnown: true,
    baseTables: [{ tableId: base.id, columns: ['id'], linkId: 'base-link' }]
  })
  const localDb = resource('consumer-db', 'database', consumer.id, { account: consumer.account })
  const dbLink = resource('db-link', 'databaseLink', consumer.id, { account: consumer.account, targetId: db.id })
  const link = (id, item) => resource(id, 'tableLink', localDb.id, {
    account: consumer.account, name: item.name, targetId: item.id
  })
  const baseLink = link('base-link', base)
  const viewLink = link('view-link', view)
  const resources = [producer, db, base, view, consumer, localDb, dbLink, baseLink, viewLink]
  const grant = (id, target, permission, shareId) => ({
    id, principalId: caller.id, selector: { type: 'named', resourceId: target }, permissions: [permission], shareId
  })
  const share = id => ({
    id, status: 'accepted', producerAccount: producer.account, consumerAccount: consumer.account, region: sourceRegion
  })
  const snapshot = {
    schemaVersion: 1, resources, principals: [caller],
    grants: [
      grant('read-base', base.id, 'SELECT', 'share-base'), grant('read-view', view.id, 'SELECT', 'share-view'),
      grant('read-db-link', dbLink.id, 'DESCRIBE'), grant('read-base-link', baseLink.id, 'DESCRIBE'),
      grant('read-view-link', viewLink.id, 'DESCRIBE')
    ],
    shares: [share('share-base'), share('share-view')],
    iam: [],
    completeness: { resources: 'complete', grants: 'complete', rlsAttachments: 'complete', shares: 'complete' }
  }
  const workgroupArn = 'arn:aws:athena:' + region + ':' + caller.account + ':workgroup/w'
  const iam = (action, arn, scope) => snapshot.iam.push({
    id: 'iam-' + snapshot.iam.length, principalId: caller.id, action, resource: arn, scope, status: 'allow'
  })
  const glueRead = item => iam('glue:GetTable', resourceArn(item, resources))
  resources.forEach(glueRead)
  iam('s3:GetObject', 'arn:aws:s3:::example/orders', 'sourceStorage')
  iam('athena:StartQueryExecution', workgroupArn, 'startQuery')
  const operation = { ...athena, workgroupArn }
  const run = extra => simulate(snapshot, { principalId: caller.id, region, operation: { ...operation, ...extra } }).operation
  return { run, snapshot, glueRead, view, viewLink, baseLink, dbLink }
}

test('#5 P2-7 T13 Athena accesses a shared table through a readable database link', () => {
  const { run, dbLink, viewLink } = crossAccountAthena()
  const linked = run({ targetId: 't', linkId: dbLink.id })
  assert.equal(step(linked, 'engineLink'), 'allow')
  assert.equal(linked.status, 'allow')
  assert.equal(run({ targetId: 't', databaseId: dbLink.id }).status, 'allow')
  assert.equal(step(run({ targetId: 't', linkId: viewLink.id }), 'engineLink'), 'deny')
  const glue = run({ type: 'GlueSparkSelect', targetId: 't', linkId: dbLink.id, mode: 'fgac', executionPrincipalId: 'p' })
  assert.equal(step(glue, 'engineLink'), 'deny')
})

test('#7 P2-1 T44 ordinary Athena VIEW uses the same exact share evidence as the base grant', () => {
  const { run, snapshot, view, viewLink } = crossAccountAthena()
  const query = { targetId: viewLink.id }
  assert.equal(step(run(query), 'source'), 'allow')
  snapshot.shares[0].resourceId = 'v'
  view.baseTables[0].shared = true
  assert.equal(step(run(query), 'source'), 'deny')
  delete snapshot.shares[0].resourceId
  snapshot.shares[0].status = 'revoked'
  assert.equal(step(run(query), 'source'), 'deny')
})

test('#5 P3-1 T44 changing only the Athena view link name blocks execution despite valid IAM for both names', () => {
  const { run, glueRead, viewLink } = crossAccountAthena()
  const query = { targetId: viewLink.id }
  const baseline = run(query)
  assert.equal(step(baseline, 'source'), 'allow')
  assert.equal(step(baseline, 'engineLink'), 'allow')
  assert.equal(baseline.status, 'allow')
  viewLink.name = 'renamed-view'
  glueRead(viewLink)
  const renamed = run(query)
  assert.equal(step(renamed, 'source'), 'allow')
  assert.equal(step(renamed, 'engineLink'), 'deny')
  assert.equal(renamed.status, 'deny')
})

test('T44 P2-1 a shared ordinary view reached through a same-name database link is uncertain', () => {
  const setup = (links = [], change = () => {}) => {
    const fixture = crossAccountAthena()
    const { snapshot, view, dbLink, glueRead } = fixture
    delete view.baseTables[0].linkId
    dbLink.name = 'd'
    change(fixture)
    glueRead(dbLink)
    snapshot.resources = snapshot.resources.filter(item => item.type !== 'tableLink' || links.includes(item.id))
    return extra => {
      const result = fixture.run({ targetId: 'v', ...extra })
      return [result.status, step(result, 'engineLink'), step(result, 'source')]
    }
  }
  const named = [{ databaseId: 'db-link' }, { linkId: 'db-link' }]
  for (const request of [{}, ...named]) {
    assert.deepEqual(setup()(request), ['unknown', 'unknown', 'unknown'])
    for (const change of [
      ({ dbLink }) => { dbLink.name = 'other' },
      ({ dbLink }) => { dbLink.targetId = 'consumer-db' },
      ({ dbLink }) => { dbLink.account = '111122223333' },
      ({ snapshot }) => { snapshot.grants = snapshot.grants.filter(item => item.id !== 'read-db-link') }
    ]) assert.deepEqual(setup([], change)(request), ['deny', 'deny', 'deny'])
  }
  const hidden = ({ snapshot }) => {
    snapshot.grants = snapshot.grants.filter(item => item.id !== 'read-db-link')
    snapshot.completeness.resources = 'partial'
  }
  assert.deepEqual(setup([], hidden)(), ['unknown', 'unknown', 'unknown'])
  const both = ['base-link', 'view-link']
  assert.deepEqual(setup(both)(), ['allow', 'allow', 'allow'])
  for (const request of named) assert.deepEqual(setup(both)(request), ['unknown', 'unknown', 'allow'])
  assert.deepEqual(setup(['view-link'])(), ['unknown', 'allow', 'unknown'])
  assert.deepEqual(setup(both, ({ view }) => { view.baseTables[0].linkId = 'db-link' })(), ['unknown', 'allow', 'unknown'])
  const unreadable = ({ snapshot }) => { snapshot.grants = snapshot.grants.filter(item => item.id !== 'read-view-link') }
  assert.deepEqual(setup(both, unreadable)(), ['unknown', 'unknown', 'allow'])
  assert.deepEqual(setup(both, unreadable)({ targetId: 'view-link' }), ['deny', 'deny', 'allow'])
  const definer = ({ view }) => { Object.assign(view, { viewType: 'securityDefiner', definerId: 'p', definerTrust: true, engineSupported: true }) }
  assert.equal(setup([], definer)(named[0])[1], 'deny')
  const [westCatalog, westDatabase] = [resource('west', 'catalog'), resource('west-d', 'database', 'west', { name: 'd' })].map(item => ({ ...item, region: 'us-west-2' }))
  const localView = resource('v', 'view', 'west-d', { region: 'us-west-2', columns, viewType: 'athena', viewRangeKnown: true, baseTables: [{ tableId: 't', columns: ['id'] }] })
  const localResources = [catalog, westCatalog, westDatabase, { ...table, region: 'us-west-2', parentId: 'west-d' }, localView,
    resource('db-link', 'databaseLink', 'c', { name: 'd', targetId: 'west-d' })]
  for (const request of [{}, ...named]) assert.equal(step(scenario({ ...athena, targetId: 'v', ...request }, { resources: localResources }), 'engineLink'), 'deny')
  assert.equal(setup()({ targetId: 't', ...named[0] })[0], 'allow')
  assert.equal(setup()({ type: 'GlueSparkSelect', targetId: 't', mode: 'fgac', executionPrincipalId: 'p', ...named[0] })[1], 'deny')
})

test('#5 P2-8 T43 a second unqualified reference cannot disappear from a proposed RLS update', () => {
  const policy = resource('policy', 'rlsPolicy', 'c')
  const changes = { resources: [catalog, database, { ...table, registration: 'lf' }, policy] }
  const operation = { type: 'UpdateRLSPolicy', targetId: policy.id, references: ['t'] }
  assert.equal(scenario({ ...operation, predicate: 'EXISTS (SELECT 1 FROM d.t)' }, changes).status, 'allow')
  const result = scenario({
    ...operation, predicate: 'EXISTS (SELECT 1 FROM d.t JOIN unqualified b ON b.id = d.t.id)'
  }, changes)
  assert.equal(result.status, 'deny')
})

test('#5 P2-9 T38 named RLS attachment checks required columns and equivalent types', () => {
  const policy = resource('policy', 'rlsPolicy', 'c', { attachmentColumns: [{ name: 'ID', type: 'int' }] })
  const operation = { type: 'AttachRLSPolicy', targetId: policy.id, tableId: table.id, setDefault: true }
  const check = (changes = {}, fields = {}) => scenario({ ...operation, ...fields }, {
    principal: { ...principal, admin: 'full' }, resources: [catalog, database, { ...table, ...changes }, policy]
  })
  assert.equal(check().status, 'allow')
  assert.equal(check({ columns: [{ name: 'missing', type: 'int' }] }).status, 'deny')
  assert.equal(check({ columns: [{ name: 'id', type: 'string' }] }).status, 'deny')
  assert.equal(check({ columns: undefined }).status, 'unknown')
  assert.equal(check({ columns: undefined }, { tableId: undefined, expression: { dept: ['sales'] } }).status, 'allow')
})

test('#5 P2-10 and #7 P2-5 T38 root and LF-Tag permissions come from one Catalog Region', () => {
  const western = resource('west', 'catalog', undefined, { region: 'us-west-2' })
  const easternTag = resource('east-tag', 'lfTag', 'c', { key: 'dept', values: ['sales'] })
  const westernTag = { ...easternTag, id: 'west-tag', parentId: western.id, region: western.region }
  const operation = { type: 'CreateLFTagExpression', catalogId: western.id, expression: { dept: ['sales'] } }
  const resources = [catalog, western, easternTag, westernTag]
  assert.equal(scenario(operation, { region: null, resources }).status, 'allow')
  assert.equal(scenario(operation, { region: null, resources: [catalog, western, easternTag] }).status, 'deny')
  const wrongRegion = scenario(operation, { resources })
  assert.equal(step(wrongRegion, 'rootCatalog'), 'deny')
  assert.equal(wrongRegion.steps.find(step => step.id === 'rootCatalog').evidence[0].kind, 'inputConflict')
})

test('#5 P2-11 T24 EMR path plugin version is checked before vending or fallback', () => {
  const location = { id: 'loc', prefix: table.location, mode: 'lf', ownerRegistered: true, fta: true,
    roleTrust: true, encrypted: false, registrationRoleId: 'job' }
  const resources = [catalog, database, { ...table, registration: 'lf', format: 'hive' }]
  const operation = { type: 'EmrS3GetObject', path: table.location + '/file', executionPrincipalId: 'job',
    lakeFormationPlugin: true, mode: 'fta', encrypted: false }
  const check = (engineVersion, fields) => scenario({ ...operation, engineVersion, ...fields }, { resources, locations: [location] })
  assert.equal(check('7.13.0').vending.credential, 'READ')
  assert.equal(check('7.12.99', { fallbackToIam: true }).status, 'deny')
  assert.equal(check('emr-7.14.0').status, 'allow')
  assert.equal(check(undefined).status, 'unknown')
  assert.equal(check(undefined, { evidence: { emrPluginVersion: 'allow' } }).status, 'allow')
  assert.equal(check('7.12.0', { lakeFormationPlugin: false }).vending.status, 'notApplicable')
})

test('#5 P2-6 and #7 P2-2 T17 Athena uses the same registered location as LF metadata and file vending', () => {
  const explicit = structuredClone(demoSnapshot)
  const locationOnly = structuredClone(explicit)
  const target = locationOnly.resources.find(item => item.id === demoQuery.operation.targetId)
  const base = simulate(explicit, demoQuery).operation
  assert.equal(step(base, 'sourceStorage'), 'allow')
  delete target.registration
  const association = simulate(locationOnly, demoQuery).operation
  assert.equal(step(association, 'sourceStorage'), 'allow')
  delete target.locationId
  const prefix = simulate(locationOnly, demoQuery).operation
  assert.equal(step(prefix, 'sourceStorage'), 'allow')
  target.registration = 'unregistered'
  const conflict = simulate(locationOnly, demoQuery).operation
  assert.equal(step(conflict, 'sourceStorage'), 'unknown')
})

test('#6 P2-2 a long explicit S3 path does not fall back to a permissive path or supplied ARN', () => {
  const tooLong = 's3://example/orders/' + '/'.repeat(4096)
  assert.equal(scenario({ ...athena, sourcePath: tooLong }).status, 'unknown')
  assert.equal(scenario({ type: 'S3GetObject', path: tooLong, objectArn: 'arn:aws:s3:::example/orders', encrypted: false }).status, 'unknown')
  assert.equal(scenario({
    type: 'CreateTable', targetId: 'd', proposedResource: { type: 'table', name: 'new', location: tooLong }
  }).status, 'unknown')
})

test('#6 P2-4 LF-Tag request values cannot coerce to the vocabulary string', () => {
  const numberTag = resource('number-tag', 'lfTag', 'c', { key: 'number', values: ['1'] })
  const operation = { type: 'CreateLFTagExpression', catalogId: 'c', expression: { number: [1] } }
  const changes = { resources: [catalog, numberTag] }
  assert.equal(scenario(operation, changes).status, 'deny')
  assert.equal(scenario({ ...operation, expression: { number: ['1'] } }, changes).status, 'allow')
})

test('#5 P2-3 T27 explicit child Catalog cannot replace the root Catalog of the Athena query', () => {
  const snapshot = structuredClone(demoSnapshot)
  const root = snapshot.resources.find(item => item.id === 'catalog')
  const rootDefault = snapshot.resources.find(item => item.id === 'default')
  const child = { ...root, id: 'child', name: 'child', parentId: root.id }
  const childDefault = { ...rootDefault, id: 'default-child', parentId: child.id }
  snapshot.resources.push(child, childDefault)
  const oldGrant = snapshot.grants.find(grant => grant.id === 'g-default')
  snapshot.grants.push({ ...oldGrant, id: 'g-child-default', selector: { type: 'named', resourceId: childDefault.id } })
  for (const item of [child, childDefault]) {
    snapshot.iam.push({
      id: 'iam-' + item.id, principalId: 'analyst', action: 'glue:GetDatabase',
      resource: resourceArn(item, snapshot.resources), status: 'allow'
    })
  }
  const check = fields => simulate(snapshot, {
    ...demoQuery, operation: { ...demoQuery.operation, ...fields }
  }).operation
  assert.equal(check({ defaultCatalogId: root.id }).status, 'allow')
  snapshot.grants = snapshot.grants.filter(grant => grant.id !== 'g-default')
  const substituted = check({ defaultCatalogId: child.id, defaultDatabaseId: childDefault.id })
  assert.equal(step(substituted, 'source'), 'allow')
  assert.equal(step(substituted, 'defaultDatabase'), 'deny')
  assert.equal(substituted.steps.find(step => step.id === 'defaultDatabase').evidence[0].kind, 'inputConflict')
  assert.equal(check({ defaultCatalogId: root.id }).status, 'deny')
})

test('operation evidence uses stable diagnostics with raw query identifiers', () => {
  const name = '顧客_名称'
  const query = { ...athena, columns: [name] }
  const first = scenario(query)
  const second = scenario(query)
  const columns = first.steps.find(item => item.id === 'source').evidence
  assert.equal(first.status, 'deny')
  assert.ok(columns.some(item => item.code === 'operation.columnSelectUnconfirmed' && item.params.column === name))
  assert.deepEqual(first.evidence, second.evidence)
  assert.ok(first.evidence.every(item => item.code && item.params && !Object.hasOwn(item, 'message')))
  assert.notDeepEqual(first.evidence.map(item => item.id), scenario({ ...query, columns: ['another_column'] }).evidence.map(item => item.id))
})

test('AWS documentation conflict evidence keeps original English quotes', () => {
  const result = scenario({ type: 'SearchTables', resourceShareType: 'FEDERATED' })
  const evidence = result.steps.find(step => step.id === 'listScope').evidence[0]
  assert.equal(evidence.code, 'operation.searchShareTypeConflict')
  assert.equal(evidence.kind, 'documentConflict')
  assert.deepEqual(evidence.sources.map(source => source.quote), [
    'The allowable values are `FOREIGN` or `ALL`.',
    'Valid Values: `FOREIGN | ALL | FEDERATED`'
  ])
  assert.ok(evidence.sources.every(source => !Object.hasOwn(source, 'translation')))
})

test('u106#20 P2-1 RLS management uses the persisted Catalog for authorization', () => {
  const foreignCatalog = resource('foreign', 'catalog', undefined, { account: 'A' })
  const policy = { id: 'policy', catalogId: catalog.id, attachmentColumns: [], predicate: 'TRUE', status: 'VALID' }
  const snapshot = {
    schemaVersion: 1, resources: [catalog, foreignCatalog], rlsPolicies: [policy], grants: [],
    principals: [{ ...principal, admin: 'full' }, { ...principal, id: 'foreign-admin', account: 'A', admin: 'full' }],
    iam: ['p', 'foreign-admin'].map(principalId => ({
      id: 'iam-' + principalId, principalId, action: 'lakeformation:UpdateRLSPolicy', resource: '*', status: 'allow'
    })),
    completeness: { grants: 'complete', resources: 'complete' }
  }
  const run = (principalId, catalogId) => simulate(snapshot, { principalId, region, operation: {
    type: 'UpdateRLSPolicy', targetId: policy.id, predicate: 'FALSE', catalogId
  } }).operation
  assert.equal(run('p', catalog.id).status, 'allow')
  assert.equal(run('foreign-admin').status, 'deny')
  const conflict = run('foreign-admin', foreignCatalog.id)
  assert.equal(conflict.status, 'deny')
  assert.ok(conflict.evidence.some(item => item.kind === 'inputConflict' && item.records.includes(policy.id)))
})

test('u106#20 P2-3 RLS rejects comma-separated FROM and CROSS JOIN', () => {
  const policy = resource('policy', 'rlsPolicy', 'c')
  const first = { ...table, registration: 'lf' }
  const second = { ...first, id: 'other', name: 'other' }
  const changes = { resources: [catalog, database, first, second, policy] }
  const check = (clause, references = ['t', 'other']) => scenario({
    type: 'UpdateRLSPolicy', targetId: policy.id, references,
    predicate: 'EXISTS (SELECT a.id, b.id FROM d.t AS a ' + clause + ')'
  }, changes)
  const inner = 'INNER JOIN d.other AS b ON a.id = b.id'
  assert.equal(check(inner).status, 'allow')
  assert.equal(check(inner, ['t']).status, 'unknown')
  for (const clause of ['CROSS JOIN d.other AS b', ', d.other AS b']) {
    assert.equal(step(check(clause), 'policyPredicate'), 'deny')
    assert.equal(check(clause).status, 'deny')
  }
})

test('u106#20 P2-4 Athena uses a workgroup ARN in the query Region', () => {
  const snapshot = structuredClone(demoSnapshot)
  const query = structuredClone(demoQuery)
  assert.equal(simulate(snapshot, query).operation.status, 'allow')
  const arn = query.operation.workgroupArn.replace(query.region, 'us-west-2')
  query.operation.workgroupArn = arn
  snapshot.iam.find(record => record.action === 'athena:StartQueryExecution').resource = arn
  const result = simulate(snapshot, query).operation
  assert.equal(step(result, 'source'), 'allow')
  assert.equal(result.status, 'deny')
  assert.ok(result.evidence.some(item => item.code === 'operation.athenaWorkgroupRegionMismatch'))
})

test('u106#20 P2-4 a local Athena workgroup can use a local link to a cross-Region source', () => {
  const { run, baseLink } = crossAccountAthena('us-west-2')
  assert.equal(run({ targetId: baseLink.id }).status, 'allow')
})

test('u106#20 P2-5 direct RLS attachment needs a live base table', () => {
  const policy = resource('policy', 'rlsPolicy', 'c', { attachmentColumns: columns })
  const check = (parent, item) => scenario({
    type: 'AttachRLSPolicy', targetId: policy.id, tableId: item.id, setDefault: true
  }, { principal: { ...principal, admin: 'full' }, resources: [catalog, parent, item, policy] })
  assert.equal(check(database, table).status, 'allow')
  for (const invalid of [{ ...table, deleted: true }, { ...table, type: 'tableLink' }, { ...table, type: 'view' }]) {
    assert.equal(step(check(database, invalid), 'attachmentTarget'), 'deny')
  }
  assert.equal(step(check({ ...database, deleted: true }, table), 'attachmentTarget'), 'deny')
})

test('u106#20 P2-6 RLS update validates with immutable persisted AttachmentColumns', () => {
  const policy = resource('policy', 'rlsPolicy', 'c', { attachmentColumns: [{ name: 'id', type: 'int' }] })
  const changes = { resources: [catalog, policy] }
  const check = (predicate, fields) => scenario({
    type: 'UpdateRLSPolicy', targetId: policy.id, predicate, ...fields
  }, changes)
  const attachmentColumns = [{ name: 'other', type: 'int' }]
  assert.equal(check('id = 2').status, 'allow')
  assert.equal(check('other = 1').status, 'deny')
  assert.equal(check('other = 1', { attachmentColumns }).status, 'deny')
  assert.equal(check('other = 1', { proposedResource: { attachmentColumns } }).status, 'deny')
})

test('u106#20 P2-7 GetTable validates the input and returned Glue object types', () => {
  const link = resource('l', 'tableLink', 'd', { targetId: 't' })
  const wrongLink = { ...link, id: 'wrong', targetId: 'd' }
  const dbLink = resource('dl', 'databaseLink', 'c', { targetId: 'd' })
  const view = resource('v', 'view', 'd')
  const changes = { resources: [catalog, database, table, link, wrongLink, dbLink, view] }
  const get = (targetId, databaseId = 'd', fields) => scenario({ type: 'GetTable', targetId, databaseId, ...fields }, changes)
  assert.equal(get('t').status, 'allow')
  assert.equal(get('v').status, 'allow')
  assert.equal(get('l').targetId, 't')
  assert.equal(get(undefined, 'dl', { name: 't' }).targetId, 't')
  assert.equal(get('dl', 'dl', { name: 't' }).targetId, 't')
  assert.equal(get('l', 'dl').targetId, 'l')
  for (const invalid of [get('d'), get('wrong'), get('d', 'dl'), get('wrong', 'dl')]) {
    assert.equal(invalid.status, 'deny')
    assert.equal(invalid.targetId, undefined)
  }
})
