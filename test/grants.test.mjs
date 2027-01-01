import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGrants, evaluateGrant, permission } from '../site/grants.mjs'
import { simulate } from '../site/simulator.mjs'

const a = '111111111111'
const b = '222222222222'
const c = '333333333333'
const region = 'us-east-1'
const p = { id: 'p', account: a, type: 'iamRole', tags: { dept: 'sales' } }
const q = { ...p, id: 'q', tags: { dept: 'hr' } }
const customer = { ...p, id: 'b-p', account: b }
const bAdmin = { ...customer, id: 'b-admin', admin: 'full' }
const ownerAdmin = { ...p, id: 'a-admin', admin: 'full' }
const account = { id: b, account: b, type: 'account' }
const foreign = { id: c, account: c, type: 'account' }
const catalog = { id: 'c', name: 'catalog', type: 'catalog', account: a, region }
const db = { id: 'd', name: 'db', type: 'database', account: a, region, parentId: 'c', catalogId: 'c' }
const tbl = {
  id: 't', name: 'table', type: 'table', account: a, region, parentId: 'd', catalogId: 'c',
  registration: 'lf', columns: [{ name: 'id', type: 'int' }, { name: 'total', type: 'int' }, { name: 'secret', type: 'string' }],
}
const share = { id: 's', status: 'accepted', mechanism: 'ram', producerAccount: a, consumerAccount: b, producerVersion: 3 }
const named = resourceId => ({ type: 'named', resourceId })
const allTables = { type: 'allTables', databaseId: 'd' }
const policy = (expression, resourceType = 'table') => ({ type: 'tagPolicy', resourceType, expression, catalogId: 'c' })
const grant = (id, principalId, selector, permissions, extra) => ({ id, principalId, selector, permissions, ...extra })
const sample = options => ({
  schemaVersion: 1, resources: [catalog, db, tbl], principals: [p, q, customer, bAdmin, ownerAdmin, account, foreign],
  grants: [], filters: [], expressions: [], optIns: [], locations: [], shares: [],
  completeness: { grants: 'complete', shares: 'complete', optIns: 'complete' }, ...options,
})
const entries = (snapshot, who = p, query) => buildGrants(snapshot, who, query)
const entry = (snapshot, target = 't', who = p, query) => entries(snapshot, who, query).get(target)
const can = (snapshot, target, op, who, grantable = false) => permission(entry(snapshot, target, who), op, grantable).status
const propose = (snapshot, proposal, who = p, extra) => evaluateGrant(snapshot, who, { type: 'GrantPermissions', grant: proposal, ...extra }, entries(snapshot, who), {})
const selected = (snapshot, who = p, target = 't') => entry(snapshot, target, who).select.filter(path => path.status === 'allow').flatMap(path => path.columns)

test('T01 named database permission stays in its database, All Tables covers current and future tables', () => {
  const second = { ...tbl, id: 't2', name: 'second' }
  const third = { ...tbl, id: 't3', name: 'third' }
  const grants = [grant('db', p.id, named('d'), ['CREATE_TABLE']), grant('table', p.id, named('t'), ['SELECT'])]
  const snapshot = sample({ resources: [catalog, db, tbl, second], grants })
  assert.equal(can(snapshot, 'd', 'CREATE_TABLE'), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT'), 'allow')
  assert.equal(can(snapshot, 't2', 'SELECT'), 'deny')
  snapshot.grants = [grant('wild', p.id, allTables, ['SELECT'])]
  snapshot.resources.push(third)
  assert.deepEqual(['t', 't2', 't3'].map(id => can(snapshot, id, 'SELECT')), ['allow', 'allow', 'allow'])
  assert.equal(can(snapshot, 'd', 'DESCRIBE'), 'allow')
})

test('T02 same-name Glue recreation does not inherit the deleted object grant', () => {
  const existing = { ...tbl, id: 'new-table' }
  const snapshot = sample({ resources: [catalog, db, existing], grants: [grant('old-grant', p.id, named('t'), ['SELECT'])] })
  assert.equal(can(snapshot, existing.id, 'SELECT'), 'deny')
})

test('T03 inherited tags honor column overrides and independent named SELECT adds a column', () => {
  const taggedDb = { ...db, tags: { Dept: 'SALES', AREA: 'us' } }
  const tagged = { ...tbl, columns: tbl.columns.map(column => column.name === 'secret' ? { ...column, tags: { dept: 'hr' } } : column) }
  const snapshot = sample({
    resources: [catalog, taggedDb, tagged], expressions: [{ id: 'sales-us', expression: { dept: ['sales'], area: ['US', 'ca'] } }],
    grants: [grant('tbac', p.id, { type: 'tagPolicy', resourceType: 'table', expressionId: 'sales-us' }, ['SELECT'])],
  })
  assert.deepEqual(selected(snapshot), ['id', 'total'])
  assert.ok(entry(snapshot).select[0].evidence.some(item => item.records?.includes('d')))
  snapshot.grants.push(grant('secret-grant', p.id, named('t'), ['SELECT'], { columns: { include: ['secret'] } }))
  assert.deepEqual(selected(snapshot).sort(), ['id', 'secret', 'total'])
  assert.ok(entry(snapshot).select.find(path => path.columns.includes('secret')).evidence.some(item => item.records?.includes('secret-grant')))
})

test('T04 and T26 partial TBAC ALTER and ALL downgrade without table-wide Super', () => {
  const tagged = { ...tbl, columns: tbl.columns.map(column => column.name === 'id' ? { ...column, tags: { grade: 'open' } } : column) }
  const taggedTotal = { ...tagged, columns: tagged.columns.map(column => column.name === 'total' ? { ...column, tags: { grade: 'team' } } : column) }
  const snapshot = sample({ resources: [catalog, db, tagged], grants: [grant('tbac', p.id, policy({ grade: ['open'] }), ['ALTER'])] })
  assert.equal(can(snapshot, 't', 'DESCRIBE'), 'allow')
  assert.equal(can(snapshot, 't', 'ALTER'), 'deny')
  snapshot.resources[2] = taggedTotal
  snapshot.grants = [grant('tbac', p.id, policy({ grade: ['open'] }), ['ALL']), grant('other', p.id, policy({ grade: ['team'] }), ['ALL'])]
  assert.deepEqual(selected(snapshot), ['id', 'total'])
  assert.ok(entry(snapshot).select.every(path => !path.super))
  assert.equal(can(snapshot, 't', 'ALL'), 'deny')
  assert.equal(can(snapshot, 't', 'DROP'), 'deny')
  snapshot.grants = [grant('full', p.id, named('t'), ['ALL'])]
  assert.equal(entry(snapshot).select[0].super, true)
})

test('T05 filtered schema retains Avro metadata, removes Spark schema keys, and rejects invalid proposals', () => {
  const avro = '{"fields":[{"name":"id","type":"int"},{"name":"secret","type":"string"}]}'
  const parameters = { 'avro.schema.literal': avro, 'spark.sql.sources.schema.part.0': 'full schema', format: 'avro' }
  const table = { ...tbl, parameters, columns: tbl.columns.map(column => column.name === 'id' ? { ...column, partitionKey: true } : column) }
  const snapshot = sample({ resources: [catalog, db, table], grants: [grant('partial', q.id, named('t'), ['SELECT'], { columns: { include: ['id'] } })] })
  const result = entry(snapshot, 't', q).metadata
  assert.deepEqual(result.columns, ['id'])
  assert.deepEqual(result.parameters, { 'avro.schema.literal': avro, format: 'avro' })
  assert.equal(propose(snapshot, grant('describe', q.id, named('t'), ['DESCRIBE']), ownerAdmin).status, 'deny')
  assert.equal(propose(snapshot, grant('exclude', q.id, named('t'), ['SELECT'], { columns: { exclude: ['id'] } }), ownerAdmin).status, 'deny')
  snapshot.grants = [grant('all-cols', q.id, named('t'), ['SELECT'])]
  assert.deepEqual(entry(snapshot, 't', q).metadata.parameters, parameters)
})

test('T06 DB creator gains no table read and late-admin DESCRIBE has both official sources', () => {
  const late = { ...ownerAdmin, appointedAt: '2026-01-02' }
  const resources = [catalog, { ...db, creatorId: p.id, createdAt: '2026-01-01' }, { ...tbl, creatorId: q.id }]
  const snapshot = sample({ resources })
  assert.equal(can(snapshot, 'd', 'CREATE_TABLE', p), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', p), 'deny')
  assert.equal(can(snapshot, 't', 'SELECT', q), 'allow')
  const decision = permission(entry(snapshot, 'd', late), 'DESCRIBE')
  assert.equal(decision.status, 'unknown')
  const conflict = decision.evidence.find(item => item.kind === 'documentConflict')
  assert.deepEqual(conflict.sources, [
    { url: 'https://docs.aws.amazon.com/lake-formation/latest/dg/implicit-permissions.html', quote: 'Have Describe access to all resources in the Data Catalog except for resources shared from another account directly to a different principal.' },
    { url: 'https://docs.aws.amazon.com/lake-formation/latest/dg/permissions-reference.html', quote: "data lake administrators added after database creation can grant permissions but don't automatically have data access permissions such as SELECT or DESCRIBE." },
  ])
  assert.equal(can(snapshot, 'd', 'CREATE_TABLE', late, true), 'allow')
  snapshot.grants = [grant('explicit', late.id, named('d'), ['DESCRIBE'])]
  assert.equal(can(snapshot, 'd', 'DESCRIBE', late), 'allow')
})

test('T07 exclusion list gives only the remaining columns with no row restriction', () => {
  const snapshot = sample({ grants: [grant('cols', p.id, named('t'), ['SELECT'], { columns: { exclude: ['secret'] } })] })
  assert.deepEqual(selected(snapshot), ['id', 'total'])
  assert.deepEqual(entry(snapshot).select[0].predicates, [])
})

test('T08 and T09 independent DCF predicates stay attached to their own sets of columns', () => {
  const identity = { ...p, type: 'identityCenter', integration: true, identityMapped: true, groups: ['g'] }
  const snapshot = sample({
    principals: [identity, { id: 'g', type: 'group', account: a }],
    resources: [catalog, db, { ...tbl, columns: [...tbl.columns, { name: 'region', type: 'string' }] }],
    filters: [{ id: 'f1', tableId: 't', columns: { include: ['id'] }, predicate: "region='US'" }, { id: 'f2', tableId: 't', columns: { include: ['total'] }, predicate: "region='JP'" }],
    grants: [grant('personal', p.id, named('t'), ['SELECT'], { filterId: 'f1' }), grant('group', 'g', named('t'), ['SELECT'], { filterId: 'f2' })],
  })
  assert.deepEqual(entry(snapshot, 't', identity).select.map(({ columns, predicates, status }) => ({ columns, predicates, status })), [
    { columns: ['id'], predicates: ["region='US'"], status: 'allow' }, { columns: ['total'], predicates: ["region='JP'"], status: 'allow' },
  ])
  assert.equal(can(snapshot, 't', 'SELECT', { ...identity, identityMapped: false }), 'deny')
})

test('T11 keeps observed reads while flagging include grant-option conflict and rejecting scope increases', () => {
  const snapshot = sample({ grants: [grant('full', p.id, named('t'), ['SELECT'], { grantable: ['SELECT'] })] })
  const partial = grant('partial', q.id, named('t'), ['SELECT'], { columns: { include: ['id'] } })
  const first = propose(snapshot, { ...partial, grantable: ['SELECT'] })
  assert.equal(first.status, 'unknown')
  const conflict = first.evidence.find(item => item.kind === 'documentConflict')
  assert.deepEqual(conflict.sources, [
    { url: 'https://docs.aws.amazon.com/lake-formation/latest/dg/data-filtering-notes.html', quote: 'To grant SELECT with the grant option and column filtering, you must use an include list, not an exclude list.' },
    { url: 'https://docs.aws.amazon.com/lake-formation/latest/dg/lf-permissions-reference.html#perms-select', quote: "When granting SELECT, you can't include the grant option if column filtering is applied." },
  ])
  snapshot.grants = [{ ...partial, id: 'existing', principalId: p.id, columns: { include: ['id', 'total'] }, grantable: ['SELECT'], effective: true }]
  assert.deepEqual(selected(snapshot), ['id', 'total'])
  assert.equal(propose(snapshot, partial).status, 'unknown')
  assert.equal(propose(snapshot, { ...partial, columns: { include: ['secret'] } }).status, 'deny')
  const excluded = { ...partial, columns: { exclude: ['secret'] }, grantable: ['SELECT'] }
  assert.equal(propose(snapshot, excluded).status, 'deny')
  snapshot.grants[0].grantable = []
  assert.equal(propose(snapshot, partial).status, 'deny')
})

test('T12 local LF-TBAC regrant uses the complete expression and a consumer admin subexpression stays bounded', () => {
  const expression = { dept: ['sales'], area: ['us'] }
  const tagged = { ...tbl, tags: { dept: 'sales', area: 'us' } }
  const offScope = { ...tagged, id: 'jp', tags: { dept: 'sales', area: 'jp' } }
  const exp = { ...db, id: 'e', type: 'lfTagExpression' }
  const snapshot = sample({
    resources: [catalog, db, tagged, offScope, exp], shares: [{ ...share, resourceId: tagged.id }],
    expressions: [{ id: 'e', expression }],
    grants: [grant('local', p.id, { ...policy(expression), expressionId: 'e' }, ['SELECT'], { grantable: ['SELECT'] }),
      grant('exp-use', p.id, named('e'), ['GRANT_WITH_LF_TAG_EXPRESSION'])],
  })
  assert.equal(propose(snapshot, grant('proposal', q.id, policy(expression), ['SELECT'])).status, 'allow')
  assert.equal(propose(snapshot, grant('proposal', q.id, policy({ dept: ['sales'] }), ['SELECT'])).status, 'deny')
  snapshot.grants = [grant('owner', account.id, policy(expression), ['SELECT'], { grantable: ['SELECT'], shareId: 's', effective: true })]
  const down = grant('consumer', customer.id, policy({ dept: ['sales'] }), ['SELECT'], { upstreamId: 'owner', grantorId: bAdmin.id })
  assert.equal(propose(snapshot, down, bAdmin).status, 'allow')
  snapshot.grants.push(down)
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'allow')
  assert.equal(can(snapshot, 'jp', 'SELECT', customer), 'deny')
})

test('T13 T14 T15 pending/revoked shares and account paths cap only the delegated permission', () => {
  const snapshot = sample({
    shares: [{ ...share, status: 'pending' }],
    resources: [catalog, db, { ...tbl, columns: [...tbl.columns, { name: 'dept', type: 'string' }, { name: 'country', type: 'string' }] }],
    filters: [{ id: 'upper', tableId: 't', columns: { include: ['id', 'total'] }, predicate: "dept='hr'" }, { id: 'lower', tableId: 't', predicate: "country='US'" }],
    grants: [grant('upper-select', b, named('t'), ['SELECT'], { grantable: ['SELECT'], shareId: 's', filterId: 'upper', effective: true })],
  })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  snapshot.shares[0].status = 'accepted'
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  snapshot.grants.push(grant('consumer', customer.id, named('t'), ['SELECT'], { filterId: 'lower', upstreamId: 'upper-select', grantorId: bAdmin.id, effective: true }))
  const paths = entry(snapshot, 't', customer).select.filter(path => path.status === 'allow')
  assert.deepEqual(paths.map(({ columns, predicates }) => ({ columns, predicates })), [{ columns: ['id', 'total'], predicates: ["dept='hr'", "country='US'"] }])
  assert.ok(paths[0].evidence.some(item => item.records?.includes('upper-select')))
  snapshot.grants.push(
    grant('direct', customer.id, named('t'), ['SELECT'], { columns: { include: ['secret'] }, shareId: 's', grantable: ['SELECT'] }),
    grant('upper-insert', b, named('t'), ['INSERT'], { grantable: ['INSERT'], shareId: 's' }),
    grant('consumer-insert', customer.id, named('t'), ['INSERT'], { upstreamId: 'upper-insert', grantorId: bAdmin.id }),
  )
  snapshot.grants[1].effective = true
  snapshot.grants[2].effective = true
  snapshot.grants[4].effective = true
  assert.equal(can(snapshot, 't', 'INSERT', customer), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', customer, true), 'deny')
  assert.equal(can(snapshot, 'd', 'DESCRIBE', customer), 'deny')
  snapshot.grants[0].revoked = true
  assert.deepEqual(selected(snapshot, customer), ['secret'])
})

test('T16 proposed share compatibility uses current versions and preserves existing version-2 share', () => {
  const org = { id: 'ou', account: a, type: 'ou' }
  const own = { ...tbl, tags: { dept: 'sales' } }
  const snapshot = sample({ principals: [p, bAdmin, account, org], resources: [catalog, db, own], shares: [{ ...share, mechanism: 'glue', producerVersion: 2, resourceId: own.id }] })
  const namedAccount = grant('proposal', b, named('t'), ['SELECT'], { grantable: ['SELECT'] })
  const tagAccount = { ...namedAccount, selector: policy({ dept: ['sales'] }) }
  assert.equal(propose(snapshot, tagAccount, ownerAdmin, { producerVersion: 2, consumerVersion: 3 }).status, 'deny')
  assert.equal(propose(snapshot, tagAccount, ownerAdmin, { producerVersion: 3, consumerVersion: 2 }).status, 'allow')
  assert.equal(propose(snapshot, namedAccount, ownerAdmin, { producerVersion: 2, consumerVersion: 3 }).status, 'allow')
  assert.equal(propose(snapshot, { ...tagAccount, principalId: org.id }, ownerAdmin, { producerVersion: 2 }).status, 'deny')
  assert.equal(propose(snapshot, { ...tagAccount, principalId: org.id }, ownerAdmin, { producerVersion: 3 }).status, 'allow')
  snapshot.resources[2] = { ...own, registration: 'hybrid' }
  assert.equal(propose(snapshot, namedAccount, ownerAdmin, { producerVersion: 3 }).status, 'deny')
  assert.equal(propose(snapshot, namedAccount, ownerAdmin, { producerVersion: 4 }).status, 'allow')
  snapshot.resources[2] = own
  snapshot.accounts = [{ id: a, crossAccountVersion: 5 }, { id: b, crossAccountVersion: 5 }]
  snapshot.grants = [{ ...tagAccount, id: 'historical', shareId: 's', effective: true }]
  assert.equal(can(snapshot, 't', 'SELECT', bAdmin), 'allow')
  assert.equal(can({ ...snapshot, resources: [...snapshot.resources, { ...own, id: 'outside', tags: { dept: 'other' } }] }, 'outside', 'SELECT', bAdmin), 'deny')
})

test('T17 an opted-in person has LF metadata and registered/vending path while others retain their IAM path', () => {
  const snapshot = sample({
    resources: [catalog, db, { ...tbl, registration: 'hybrid' }],
    grants: [grant('compat', 'IAMAllowedPrincipals', named('t'), ['ALL']), grant('id-only', p.id, named('t'), ['SELECT'], { columns: { include: ['id'] } })],
    optIns: [{ id: 'opt', principalId: p.id, selector: named('t') }],
  })
  assert.deepEqual([entry(snapshot).hybrid.metadata, entry(snapshot).hybrid.storage], ['lf', 'lf'])
  assert.deepEqual(entry(snapshot).metadata.columns, ['id'])
  assert.deepEqual([entry(snapshot, 't', q).hybrid.metadata, entry(snapshot, 't', q).hybrid.storage], ['iam', 'iam'])
  snapshot.resources[2].registration = 'unregistered'
  assert.deepEqual([entry(snapshot).hybrid.metadata, entry(snapshot).hybrid.storage], ['lf', 'iam'])
})

test('T18 hybrid account opt-in needs parent DB, excludes non-admins, and accepts individual opt-in', () => {
  const snapshot = sample({
    resources: [catalog, db, { ...tbl, registration: 'hybrid' }], shares: [{ ...share, resourceId: tbl.id }],
    grants: [
      grant('comp', 'IAMAllowedPrincipals', named('t'), ['ALL']),
      grant('up', b, allTables, ['SELECT'], { shareId: 's', grantable: ['SELECT'] }),
      grant('down', customer.id, allTables, ['SELECT'], { upstreamId: 'up', grantorId: bAdmin.id }),
    ],
    optIns: [{ id: 'acct-table', account: a, principalId: b, selector: allTables }],
  })
  assert.equal(entry(snapshot, 't', bAdmin).hybrid.metadata, 'iam')
  snapshot.optIns.push({ id: 'acct-db', account: a, principalId: b, selector: named('d') })
  assert.equal(entry(snapshot, 't', bAdmin).hybrid.metadata, 'lf')
  assert.equal(entry(snapshot, 't', customer).hybrid.metadata, 'iam')
  snapshot.optIns.push({ id: 'p-table', account: b, principalId: customer.id, selector: named('t') })
  assert.equal(entry(snapshot, 't', customer).hybrid.metadata, 'lf')
  snapshot.grants[2] = grant('direct', customer.id, named('t'), ['SELECT'], { shareId: 's' })
  snapshot.optIns[2].account = a
  assert.equal(entry(snapshot, 't', customer).hybrid.metadata, 'lf')
  snapshot.grants = [grant('all-iam', 'ALLIAMPrincipals', named('t'), ['SELECT'], { account: a })]
  assert.equal(can(snapshot, 't', 'SELECT', p), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
})

test('T21 cross-account location regrant uses owner Catalog ID and bypasses RAM', () => {
  const location = { id: 'loc', type: 'location', account: a, region, name: 's3://bucket/private', prefix: 's3://bucket/private', catalogId: 'c' }
  const child = { ...location, id: 'child', prefix: 's3://bucket/private/child' }
  const unrelated = { ...location, id: 'unrelated', prefix: 's3://bucket/private-x' }
  const snapshot = sample({
    locations: [location, child, unrelated],
    grants: [grant('owner', b, named('loc'), ['DATA_LOCATION_ACCESS'], { grantable: ['DATA_LOCATION_ACCESS'] }),
      grant('local', customer.id, named('loc'), ['DATA_LOCATION_ACCESS'], { upstreamId: 'owner', grantorId: bAdmin.id, registrationCatalogId: 'c' })],
  })
  assert.equal(can(snapshot, 'loc', 'DATA_LOCATION_ACCESS', customer), 'allow')
  assert.equal(can(snapshot, 'child', 'DATA_LOCATION_ACCESS', customer), 'allow')
  assert.equal(can(snapshot, 'unrelated', 'DATA_LOCATION_ACCESS', customer), 'deny')
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  snapshot.grants[1].registrationCatalogId = b
  assert.equal(can(snapshot, 'loc', 'DATA_LOCATION_ACCESS', customer), 'deny')
})

test('T22 T30 ABAC permission never creates automatic DESCRIBE at the target or a parent', () => {
  const condition = { tags: { dept: ['sales'] } }
  const snapshot = sample({ grants: [
    grant('abac', 'ALLPrincipals', allTables, ['SELECT'], { condition }),
    grant('abac-db', 'ALLPrincipals', named('d'), ['CREATE_TABLE'], { condition }),
  ] })
  assert.equal(can(snapshot, 't', 'SELECT', p), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', p, true), 'deny')
  assert.equal(can(snapshot, 't', 'SELECT', q), 'deny')
  assert.equal(can(snapshot, 'd', 'CREATE_TABLE', p), 'allow')
  assert.deepEqual(['c', 'd', 't'].map(target => can(snapshot, target, 'DESCRIBE', p)), ['deny', 'deny', 'deny'])
  snapshot.grants = [grant('named-db', p.id, named('d'), ['CREATE_TABLE'])]
  assert.equal(can(snapshot, 'c', 'DESCRIBE', p), 'allow')
})

test('T25 missing producer records preserve unknown until the resource grant collection is declared complete', () => {
  const snapshot = sample({ completeness: { grants: { t: 'partial', d: 'complete' } } })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'unknown')
  assert.equal(can(snapshot, 'd', 'DESCRIBE', customer), 'deny')
  snapshot.completeness.grants.t = 'complete'
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
})

test('T29 named SELECT versus table mutations applies in both directions and unordered snapshots stay unknown', () => {
  for (const op of ['ALTER', 'DROP', 'DELETE', 'INSERT']) {
    const partial = grant('p-select', p.id, named('t'), ['SELECT'], { columns: { include: ['id'] } })
    const mutations = grant('p-mutate', p.id, named('t'), [op])
    const snapshot = sample({ grants: [mutations] })
    assert.equal(propose(snapshot, partial, ownerAdmin).status, 'deny', op)
    snapshot.grants = [partial]
    assert.equal(propose(snapshot, mutations, ownerAdmin).status, 'deny', op)
    snapshot.grants = [mutations, partial]
    assert.deepEqual([can(snapshot, 't', 'SELECT'), can(snapshot, 't', op)], ['unknown', 'unknown'], op)
    snapshot.grants = [{ ...mutations, order: 2 }, { ...partial, order: 1 }]
    assert.deepEqual([can(snapshot, 't', 'SELECT'), can(snapshot, 't', op)], ['allow', 'deny'], op)
  }
})

test('T31 shared DB account-level path grants creator and consumer administrators inside their own account', () => {
  const creatorTable = { ...tbl, creatorId: customer.id, creationGrantId: 'down' }
  const local = { ...customer, id: 'local' }
  const up = grant('up', b, named('d'), ['CREATE_TABLE'], { shareId: 's', grantable: ['CREATE_TABLE'] })
  const down = grant('down', customer.id, named('d'), ['CREATE_TABLE'], { upstreamId: 'up', grantorId: bAdmin.id })
  const snapshot = sample({ principals: [...sample().principals, local], resources: [catalog, db, creatorTable], grants: [up, down], shares: [share] })
  assert.equal(can(snapshot, 't', 'ALL', customer), 'allow')
  assert.equal(can(snapshot, 't', 'ALL', bAdmin), 'allow')
  assert.equal(propose(snapshot, grant('proposed', local.id, named('t'), ['SELECT']), bAdmin).status, 'allow')
  assert.equal(propose(snapshot, grant('proposed', p.id, named('t'), ['SELECT']), bAdmin, { producerVersion: 4 }).status, 'deny')
  assert.equal(propose(snapshot, grant('proposed', c, named('t'), ['SELECT'], { grantable: ['SELECT'] }), bAdmin, { producerVersion: 4 }).status, 'deny')
  assert.equal(propose(snapshot, grant('proposed', p.id, named('t'), ['SELECT']), ownerAdmin).status, 'allow')
  snapshot.grants = [{ ...down, shareId: 's', upstreamId: undefined }]
  assert.equal(can(snapshot, 't', 'ALL', customer), 'allow')
  assert.equal(can(snapshot, 't', 'ALL', bAdmin), 'unknown')
})

test('T32 existing aws/glue ciphertext blocks only that object from cross-account sharing', () => {
  const old = { ...tbl, id: 'old', encryption: { kind: 'awsGlue' } }
  const current = { ...tbl, encryption: { kind: 'none' } }
  const snapshot = sample({
    resources: [{ ...catalog, currentEncryption: 'none' }, db, old, current], shares: [share],
    grants: [grant('old-grant', customer.id, named('old'), ['SELECT'], { shareId: 's' }), grant('new-grant', customer.id, named('t'), ['SELECT'], { shareId: 's' })],
  })
  assert.equal(can(snapshot, 'old', 'SELECT', customer), 'deny')
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'allow')
})

test('T33 DROP grants DESCRIBE on the link itself and does not grant target ALTER', () => {
  const link = { ...tbl, id: 'l', type: 'tableLink', targetId: 't' }
  const snapshot = sample({ resources: [catalog, db, tbl, link], grants: [grant('drop', p.id, named('l'), ['DROP'])] })
  assert.equal(can(snapshot, 'l', 'DROP'), 'allow')
  assert.equal(can(snapshot, 'l', 'DESCRIBE'), 'allow')
  assert.equal(can(snapshot, 't', 'ALTER'), 'deny')
})

test('T36 UDF AnyResource scope, revoked default, function resource sharing, and reverse table grant', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const udfIdentity = { id: 'udf-principal', account: a, type: 'udf' }
  const newTable = { ...tbl, id: 'new' }
  const outside = { ...tbl, id: 'outside', catalogId: 'c2', parentId: 'd2' }
  const shared = { ...tbl, id: 'shared', account: b, catalogId: 'b-c', parentId: 'b-d' }
  const execute = grant('execute', p.id, named('udf'), ['EXECUTE'])
  const snapshot = sample({
    principals: [...sample().principals, udfIdentity], resources: [catalog, db, tbl, udf, newTable, outside, shared],
    shares: [{ ...share, producerAccount: b, consumerAccount: a }],
    grants: [execute, grant('udf-default', udfIdentity.id, { type: 'anyTable', catalogId: 'c' }, ['SELECT'])],
  })
  assert.equal(can(snapshot, 'udf', 'EXECUTE', p), 'allow')
  assert.deepEqual(['t', 'new', 'outside'].map(target => can(snapshot, target, 'SELECT', udfIdentity)), ['allow', 'allow', 'deny'])
  assert.equal(propose(snapshot, grant('external', b, named('udf'), ['EXECUTE'], { grantable: ['EXECUTE'], mechanism: 'ram' }), ownerAdmin, { producerVersion: 4 }).status, 'deny')
  snapshot.grants = [execute, grant('only-old', udfIdentity.id, named('t'), ['SELECT']), grant('cross-account', udfIdentity.id, named('shared'), ['SELECT'], { shareId: 's' })]
  assert.deepEqual(['t', 'new', 'shared'].map(target => can(snapshot, target, 'SELECT', udfIdentity)), ['allow', 'deny', 'allow'])
  assert.equal(can(snapshot, 'udf', 'EXECUTE', p), 'allow')
})

test('T38 management rights describe the tag/expression but do not grant data; expression grants stay local', () => {
  const tag = { ...db, id: 'tag', type: 'lfTag' }
  const expression = { ...db, id: 'expr', type: 'lfTagExpression', creatorId: q.id }
  const snapshot = sample({
    resources: [catalog, db, tbl, tag, expression],
    grants: [grant('associate', p.id, named('tag'), ['ASSOCIATE']), grant('expression-ref', p.id, named('expr'), ['GRANT_WITH_LF_TAG_EXPRESSION'])],
  })
  assert.equal(can(snapshot, 'tag', 'DESCRIBE'), 'allow')
  assert.equal(can(snapshot, 'expr', 'DESCRIBE'), 'allow')
  assert.equal(can(snapshot, 'expr', 'ALTER', q), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT'), 'deny')
  assert.equal(propose(snapshot, grant('external', b, named('expr'), ['ALTER'], { grantable: ['ALTER'] }), ownerAdmin, { producerVersion: 4 }).status, 'deny')
})

test('T39 Quick Enterprise group SELECT requires effective integration and request identity mapping', () => {
  const quick = { ...p, type: 'quick', groups: ['quick-group'], integration: true, identityMapped: true }
  const quickGroup = { id: 'quick-group', type: 'group', integration: true, account: a }
  const snapshot = sample({ principals: [quick, quickGroup], grants: [grant('group-grant', quickGroup.id, named('t'), ['SELECT'])] })
  assert.equal(can(snapshot, 't', 'SELECT', quick), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', { ...quick, integration: undefined, identityMapped: undefined }), 'unknown')
  assert.equal(can(snapshot, 't', 'SELECT', { ...quick, groups: [] }), 'deny')
})

test('T40 retains grants on datashare source loss and discards grants on Glue mapping loss', () => {
  const databaseMapping = { ...db, federation: 'redshiftDatashare', sourceStatus: 'missing' }
  const snapshot = sample({
    resources: [catalog, databaseMapping, { ...tbl, sourceStatus: 'missing' }],
    grants: [grant('source-select', p.id, named('t'), ['SELECT'], { grantable: ['SELECT'] })],
  })
  assert.equal(can(snapshot, 't', 'SELECT'), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', p, true), 'allow')
  snapshot.resources[1].sourceStatus = 'available'
  snapshot.resources[2].sourceStatus = 'available'
  assert.equal(can(snapshot, 't', 'SELECT'), 'allow')
  snapshot.resources[1].mappingDeleted = true
  assert.equal(can(snapshot, 't', 'SELECT'), 'deny')
})

test('Catalog SUPER_USER grants descendants and excludes current Catalog ALTER and DROP', () => {
  const descendant = { ...catalog, id: 'inner', parentId: 'c' }
  const snapshot = sample({
    resources: [catalog, descendant, db, tbl],
    grants: [grant('su', p.id, named('c'), ['SUPER_USER'])],
  })
  assert.equal(can(snapshot, 'c', 'CREATE_DATABASE'), 'allow')
  assert.equal(can(snapshot, 'c', 'ALTER'), 'deny')
  assert.equal(can(snapshot, 'c', 'DROP', p, true), 'deny')
  assert.equal(can(snapshot, 'inner', 'ALTER', p, true), 'allow')
  assert.equal(can(snapshot, 't', 'SELECT', p, true), 'allow')
})

test('P2-3 T40 rejects impossible datashare IAMAllowedPrincipals grants and preserves the LF route', () => {
  const databaseMapping = { ...db, federation: 'redshiftDatashare' }
  const compatibility = grant('compat', 'IAMAllowedPrincipals', named('t'), ['ALL'])
  const snapshot = sample({ resources: [catalog, databaseMapping, tbl], grants: [compatibility] })
  const result = entry(snapshot)
  assert.equal(result.hybrid.metadata, 'lf')
  assert.ok(result.hybrid.evidence.some(item => item.records?.includes('compat') && item.sources?.some(source => source.url.includes('notes-rs-datashare'))))
  assert.equal(propose(snapshot, compatibility, ownerAdmin).status, 'deny')
  assert.equal(propose(snapshot, { ...compatibility, selector: allTables }, ownerAdmin).status, 'deny')
})

test('P2-3 T40 refuses IAMAllowedPrincipals on datashare tables from every scope and reports conflicting records', () => {
  const federation = 'redshiftDatashare'
  const compatibility = grant('compat', 'IAMAllowedPrincipals', named('t'), ['ALL'])
  const plain = { ...tbl, registration: 'unregistered', tags: { dept: 'sales' } }
  const imported = (resources, grants = []) => {
    const { hybrid } = entry(sample({ resources, grants }))
    return [hybrid.metadata, hybrid.evidence.find(item => item.code === 'grant.datashareIamAllowedPrincipalsDisabled')?.kind]
  }
  const mapped = { ...db, federation }
  const flagged = { ...plain, iamAllowedPrincipals: true }
  assert.deepEqual(imported([catalog, db, flagged]), ['iam', undefined])
  assert.deepEqual(imported([catalog, mapped, flagged]), ['lf', 'inputConflict'])
  assert.deepEqual(imported([catalog, mapped, plain], [compatibility]), ['lf', 'inputConflict'])
  assert.deepEqual(imported([{ ...catalog, federation }, db, plain], [compatibility]), ['lf', 'inputConflict'])
  assert.deepEqual(imported([catalog, mapped, plain]), ['lf', undefined])
  for (const permissions of [['SELECT'], ['DESCRIBE']]) {
    for (const scope of [named('t'), allTables, policy({ dept: ['sales'] })]) {
      const partial = { ...compatibility, selector: scope, permissions }
      assert.deepEqual(imported([catalog, mapped, plain], [partial]), ['lf', 'inputConflict'])
      assert.deepEqual(imported([catalog, db, plain], [partial]), ['lf', undefined])
    }
    for (const inactive of [{ revoked: true }, { effective: false }, { selector: named('d') }]) {
      assert.deepEqual(imported([catalog, mapped, plain], [{ ...compatibility, permissions, ...inactive }]), ['lf', undefined])
    }
  }
  const offer = (selector, ...resources) => propose(sample({ resources: [catalog, ...resources] }), { ...compatibility, selector }, ownerAdmin).status
  for (const [selector, ...tables] of [[named('t'), plain], [allTables], [policy({ dept: ['sales'] }), plain]]) {
    assert.equal(offer(selector, db, ...tables), 'allow')
    assert.equal(offer(selector, mapped, ...tables), 'deny')
  }
})

test('P2-4 T36 distinguishes explicit RAM UDF grants, unknown mechanisms, and observed EMR grants', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const execution = grant('execution', customer.id, named(udf.id), ['EXECUTE'], { shareId: 's', effective: true })
  const snapshot = sample({
    resources: [catalog, db, udf], grants: [execution],
    shares: [{ ...share, mechanism: undefined }],
  })
  assert.equal(can(snapshot, udf.id, 'EXECUTE', customer), 'unknown')
  assert.equal(propose(snapshot, { ...execution, shareId: undefined }, ownerAdmin, { producerVersion: 4 }).status, 'unknown')
  snapshot.shares[0].mechanism = 'ram'
  assert.equal(can(snapshot, udf.id, 'EXECUTE', customer), 'deny')
  snapshot.shares[0].mechanism = 'emr'
  assert.equal(can(snapshot, udf.id, 'EXECUTE', customer), 'allow')
  snapshot.shares[0].status = 'revoked'
  assert.equal(can(snapshot, udf.id, 'EXECUTE', customer), 'deny')
})

test('P2-4 T36 EMR UDF grants need an observed mechanism and a role grant below the account grant', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const direct = grant('direct', customer.id, named(udf.id), ['EXECUTE'], { mechanism: 'emr', effective: true })
  const upper = { ...direct, id: 'upper', principalId: b, grantable: ['EXECUTE'] }
  const lower = grant('lower', customer.id, named(udf.id), ['EXECUTE'], { upstreamId: 'upper', grantorId: bAdmin.id })
  const execute = (grants, shares = []) => can(sample({ resources: [catalog, db, udf], grants, shares }), udf.id, 'EXECUTE', customer)
  assert.equal(execute([direct]), 'allow')
  assert.equal(execute([{ ...direct, effective: undefined }]), 'unknown')
  assert.equal(execute([{ ...direct, shareId: 's' }], [share]), 'unknown')
  assert.equal(propose(sample({ resources: [catalog, db, udf] }), direct, ownerAdmin, { producerVersion: 4 }).status, 'unknown')
  assert.equal(execute([upper]), 'deny')
  assert.equal(execute([upper, lower]), 'allow')
  assert.equal(execute([{ ...upper, grantable: [] }, lower]), 'deny')
})

test('P2-4 T36 a UDF grant and its share that name different mechanisms are uncertain, also for a re-grant', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const direct = grant('direct', customer.id, named(udf.id), ['EXECUTE'], { effective: true })
  const upper = { ...direct, id: 'upper', principalId: b, mechanism: 'emr', grantable: ['EXECUTE'] }
  const lower = { ...direct, id: 'lower', upstreamId: 'upper', grantorId: bAdmin.id }
  for (const [item, ...above] of [[direct], [lower, upper]]) {
    const execute = (mechanism, shared) => can(sample({
      resources: [catalog, db, udf], shares: [{ ...share, mechanism: shared }], grants: [{ ...item, mechanism, shareId: 's' }, ...above],
    }), udf.id, 'EXECUTE', customer)
    assert.equal(execute('emr', 'emr'), 'allow')
    assert.equal(execute('ram', 'emr'), 'unknown')
    assert.equal(execute('emr', 'ram'), 'unknown')
    for (const shared of ['ram', undefined]) assert.equal(execute('ram', shared), 'deny')
    assert.equal(execute(undefined, 'ram'), 'deny')
  }
})

test('P2-4 T36 a RAM transport is refused however the UDF grant records it, and RAM beside EMR is a conflict', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const resources = [catalog, db, udf]
  const direct = grant('direct', customer.id, named(udf.id), ['EXECUTE'], { effective: true })
  const upper = { ...direct, id: 'upper', principalId: b, mechanism: 'emr', grantable: ['EXECUTE'] }
  const lower = { ...direct, id: 'lower', upstreamId: 'upper', grantorId: bAdmin.id }
  const offer = fields => propose(sample({ resources }), { ...direct, ...fields }, ownerAdmin, { producerVersion: 4 }).status
  for (const fields of [{ mechanism: 'RAM' }, { shareMechanism: 'ram' }, { shareMechanism: 'RAM' }]) {
    assert.equal(offer(fields), 'deny')
    for (const grants of [[{ ...direct, ...fields }], [{ ...lower, ...fields }, upper]]) {
      assert.equal(can(sample({ resources, grants }), udf.id, 'EXECUTE', customer), 'deny')
    }
  }
  for (const fields of [{ mechanism: 'EMR' }, { shareMechanism: 'emr' }]) {
    assert.equal(offer(fields), 'unknown')
    assert.equal(can(sample({ resources, grants: [{ ...direct, ...fields }] }), udf.id, 'EXECUTE', customer), 'allow')
  }
  const both = { mechanism: 'emr', shareMechanism: 'ram' }
  assert.equal(offer(both), 'unknown')
  assert.equal(offer({ ...both, grantable: ['EXECUTE'] }), 'deny')
  for (const [fields, mechanism] of [[{ mechanism: 'EMR' }, 'RAM'], [{ shareMechanism: 'RAM' }, 'emr'], [both]]) {
    for (const grants of [[{ ...direct, ...fields, shareId: 's' }], [{ ...lower, ...fields, shareId: 's' }, upper]]) {
      const execute = permission(entry(sample({ resources, grants, shares: [{ ...share, mechanism }] }), udf.id, customer), 'EXECUTE')
      assert.equal(execute.status, 'unknown')
      assert.ok(execute.evidence.some(item => item.kind === 'inputConflict'))
    }
  }
})

test('P2-4 T36 a transport that is not text never counts as EMR', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const direct = grant('direct', customer.id, named(udf.id), ['EXECUTE'], { effective: true })
  const upper = { ...direct, id: 'upper', principalId: b, mechanism: 'emr', grantable: ['EXECUTE'] }
  const lower = { ...direct, id: 'lower', upstreamId: 'upper', grantorId: bAdmin.id }
  const scene = (grants, mechanism = 'ram') => sample({ resources: [catalog, db, tbl, udf], grants, shares: [{ ...share, mechanism }] })
  const execute = (item, mechanism) => can(scene([item, upper], mechanism), udf.id, 'EXECUTE', customer)
  const offer = (fields, actor, id = 'grant') => simulate(scene([upper]), {
    principalId: actor.id, operation: { type: 'GrantPermissions', grant: fields, producerVersion: 4 }
  }).operation.steps.find(item => item.id === id)?.status
  for (const odd of [['emr'], ['ram'], { toString: 'emr' }, 7, true, false]) {
    for (const item of [direct, lower]) {
      for (const fields of [{ mechanism: odd }, { shareMechanism: odd }, { mechanism: 'emr', shareMechanism: odd }]) assert.equal(execute({ ...item, ...fields }), 'unknown')
      assert.equal(execute({ ...item, shareId: 's' }, odd), 'unknown')
    }
    assert.equal(offer({ ...direct, mechanism: odd }, ownerAdmin), 'unknown')
    assert.equal(offer({ ...lower, mechanism: odd }, bAdmin), 'unknown')
  }
  assert.equal(offer({ ...direct, mechanism: 'RAM' }, ownerAdmin, 'grantRam'), 'unknown')
})

test('P2-4 T36 a proposed UDF re-grant inside the consumer account gets the transport decision of an imported one', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const upper = grant('upper', b, named(udf.id), ['EXECUTE'], { mechanism: 'emr', effective: true, grantable: ['EXECUTE'] })
  const onTable = grant('table', b, named('t'), ['SELECT'], { shareId: 's', grantable: ['SELECT'] })
  const snapshot = sample({ resources: [catalog, db, tbl, udf], grants: [upper, onTable], shares: [share] })
  const regrant = fields => propose(snapshot, grant('new', customer.id, named(udf.id), ['EXECUTE'], fields), bAdmin).status
  for (const upstreamId of ['upper', undefined]) {
    for (const fields of [{}, { mechanism: 'emr' }, { mechanism: '' }, { mechanism: null }]) assert.equal(regrant({ upstreamId, ...fields }), 'allow')
    for (const fields of [{ mechanism: 'ram' }, { shareMechanism: 'RAM' }, { shareId: 's' }]) assert.equal(regrant({ upstreamId, ...fields }), 'deny')
    for (const fields of [{ mechanism: 'emr', shareMechanism: 'ram' }, { mechanism: 'emr', shareId: 's' }]) assert.equal(regrant({ upstreamId, ...fields }), 'unknown')
  }
  assert.equal(propose(snapshot, grant('new', customer.id, named('t'), ['SELECT'], { upstreamId: 'table', mechanism: 'ram' }), bAdmin).status, 'allow')
})

test('P2-4 T36 a UDF re-grant that states a mechanism other than EMR or RAM is uncertain', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const upper = grant('upper', b, named(udf.id), ['EXECUTE'], { mechanism: 'emr', effective: true, grantable: ['EXECUTE'] })
  const scene = (...grants) => sample({ resources: [catalog, db, tbl, udf], grants, shares: [{ ...share, mechanism: 'glue' }] })
  const decide = fields => {
    const lower = { ...upper, id: 'lower', principalId: customer.id, upstreamId: 'upper', grantorId: bAdmin.id, grantable: [], mechanism: undefined, ...fields }
    return [propose(scene(upper), lower, bAdmin), permission(entry(scene(upper, lower), udf.id, customer), 'EXECUTE')]
  }
  for (const fields of [{ mechanism: 'unknown' }, { mechanism: 'glue' }, { shareMechanism: 'Glue' }, { shareId: 's' }]) {
    for (const decision of decide(fields)) {
      assert.equal(decision.status, 'unknown', JSON.stringify(fields))
      assert.ok(decision.evidence.every(item => item.kind !== 'inputConflict'))
    }
  }
  for (const fields of [{}, { mechanism: 'EMR' }]) assert.deepEqual(decide(fields).map(decision => decision.status), ['allow', 'allow'])
})

test('P2-4 T36 an account-only EXECUTE grant leaves an administrator as the runtime role uncertain but able to re-grant', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const upper = grant('upper', b, named(udf.id), ['EXECUTE'], { mechanism: 'emr', effective: true, grantable: ['EXECUTE'] })
  const toAdmin = { ...upper, id: 'to-admin', principalId: bAdmin.id, grantable: [] }
  const regrant = { ...toAdmin, upstreamId: 'upper', grantorId: bAdmin.id }
  const scene = grants => sample({ resources: [catalog, db, tbl, udf], grants, shares: [share] })
  const decision = permission(entry(scene([upper]), udf.id, bAdmin), 'EXECUTE')
  assert.equal(decision.status, 'unknown')
  assert.ok(decision.evidence.every(item => item.kind !== 'inputConflict'))
  assert.equal(can(scene([upper]), udf.id, 'EXECUTE', customer), 'deny')
  assert.equal(can(scene([]), udf.id, 'EXECUTE', bAdmin), 'deny')
  for (const grants of [[toAdmin], [upper, regrant], [upper, toAdmin]]) assert.equal(can(scene(grants), udf.id, 'EXECUTE', bAdmin), 'allow')
  assert.equal(can(scene([upper]), udf.id, 'EXECUTE', bAdmin, true), 'allow')
  assert.equal(propose(scene([upper]), { ...regrant, principalId: customer.id }, bAdmin).status, 'allow')
  assert.equal(can(scene([upper]), udf.id, 'EXECUTE', account), 'allow')
  assert.equal(can(scene([{ ...upper, principalId: a }]), udf.id, 'EXECUTE', ownerAdmin), 'allow')
  for (const principals of [[bAdmin], [bAdmin, { ...account, id: 'consumer' }]]) {
    const grants = [{ ...upper, principalId: principals[1]?.id ?? b }]
    assert.equal(can({ ...scene(grants), principals }, udf.id, 'EXECUTE', bAdmin), 'unknown')
  }
  const onTable = grant('table', b, named('t'), ['SELECT', 'DESCRIBE'], { shareId: 's', grantable: ['SELECT', 'DESCRIBE'] })
  for (const action of ['SELECT', 'DESCRIBE']) assert.equal(can(scene([onTable]), 't', action, bAdmin), 'allow')
})

test('P2-4 T36 an EXECUTE grant to an organization alone leaves a member account administrator as the runtime role uncertain', () => {
  const udf = { ...tbl, id: 'udf', type: 'udf', governanceMode: 'LAKE_FORMATION' }
  const memberships = ['org']
  const [role, admin] = [customer, bAdmin].map(item => ({ ...item, memberships }))
  for (const type of ['organization', 'ou']) {
    const upper = grant('upper', 'org', named(udf.id), ['EXECUTE'], { mechanism: 'emr', effective: true, grantable: ['EXECUTE'] })
    const toAdmin = { ...upper, id: 'to-admin', principalId: admin.id, grantable: [] }
    const regrant = { ...toAdmin, upstreamId: 'upper', grantorId: admin.id }
    const onTable = grant('table', 'org', named('t'), ['SELECT', 'DESCRIBE'], { shareId: 's', grantable: ['SELECT', 'DESCRIBE'] })
    const scene = (...grants) => sample({
      resources: [catalog, db, tbl, udf], grants, shares: [share], principals: [role, admin, bAdmin, ownerAdmin, account, { id: 'org', account: a, type }]
    })
    const decision = permission(entry(scene(upper), udf.id, admin), 'EXECUTE')
    assert.equal(decision.status, 'unknown')
    assert.ok(decision.evidence.every(item => item.kind !== 'inputConflict'))
    for (const grants of [[toAdmin], [upper, regrant], [upper, toAdmin]]) assert.equal(can(scene(...grants), udf.id, 'EXECUTE', admin), 'allow')
    assert.equal(can(scene(upper), udf.id, 'EXECUTE', role), 'deny')
    assert.equal(can(scene(upper), udf.id, 'EXECUTE', { ...admin, memberships: [] }), 'deny')
    assert.equal(can(scene(upper), udf.id, 'EXECUTE', admin, true), 'allow')
    assert.equal(propose(scene(upper), { ...regrant, principalId: role.id }, admin).status, 'allow')
    for (const action of ['SELECT', 'DESCRIBE']) assert.equal(can(scene(onTable), 't', action, admin), 'allow')
  }
})

test('T38 scoped LF tag vocabulary can be imported outside the Catalog resource list', () => {
  const tag = { id: 'tag', account: a, region, catalogId: 'c', key: 'dept', values: ['sales', 'hr'] }
  const snapshot = sample({ lfTags: [tag], grants: [grant('admin', p.id, named('tag'), ['MANAGE_TAG_POLICY'], { tagValues: ['sales'] })] })
  assert.equal(can(snapshot, 'tag', 'MANAGE_TAG_POLICY'), 'allow')
  assert.deepEqual(entry(snapshot, 'tag').paths.find(path => path.action === 'MANAGE_TAG_POLICY').grant.tagValues, ['sales'])
  assert.equal(can(snapshot, 't', 'SELECT'), 'deny')
})

test('T01 All Tables grant still exposes the database while it has no tables', () => {
  const snapshot = sample({ resources: [catalog, db], grants: [grant('future', p.id, allTables, ['SELECT'])] })
  assert.equal(can(snapshot, 'd', 'DESCRIBE'), 'allow')
})

test('T03 LF-TBAC scope in one Region does not grant data in another Region', () => {
  const otherRegion = 'us-west-2'
  const tagged = { ...tbl, tags: { dept: 'sales' } }
  const outside = { ...tagged, id: 'outside', region: otherRegion, parentId: 'd2', catalogId: 'c2' }
  const snapshot = sample({
    resources: [catalog, db, tagged, { ...catalog, id: 'c2', region: otherRegion }, { ...db, id: 'd2', region: otherRegion, catalogId: 'c2', parentId: 'c2' }, outside],
    grants: [grant('scoped', p.id, { type: 'tagPolicy', resourceType: 'table', expression: { dept: ['sales'] } }, ['SELECT'], { region })],
  })
  assert.equal(can(snapshot, 't', 'SELECT'), 'allow')
  assert.equal(can(snapshot, 'outside', 'SELECT'), 'deny')
  delete snapshot.grants[0].region
  assert.equal(can(snapshot, 'outside', 'SELECT'), 'unknown')
})

test('T07 excluding a nested field does not disclose it through the enclosing struct', () => {
  const customerColumn = { name: 'customer', type: 'struct<name:string,email:string>' }
  const nestedName = { name: '"customer"."name"', type: 'string', path: ['customer', 'name'] }
  const nestedEmail = { name: '"customer"."email"', type: 'string', path: ['customer', 'email'] }
  const resource = { ...tbl, columns: [tbl.columns[0], customerColumn, nestedName, nestedEmail] }
  const snapshot = sample({
    resources: [catalog, db, resource], grants: [grant('field', p.id, named('t'), ['SELECT'], { columns: { exclude: [nestedEmail.name] } })],
  })
  assert.deepEqual(selected(snapshot), ['id', nestedName.name])
  assert.deepEqual(entry(snapshot).metadata.columns, ['id', nestedName.name])
  snapshot.grants[0].columns = { include: ['customer'] }
  assert.deepEqual(selected(snapshot), [customerColumn.name, nestedName.name, nestedEmail.name])
})

test('T10 T15 cannot produce datashare cell access by combining separate upstream column and row filters', () => {
  const snapshot = sample({
    resources: [catalog, { ...db, federation: 'redshiftDatashare' }, tbl],
    shares: [{ ...share, producerVersion: 4 }],
    filters: [{ id: 'predicate', tableId: 't', predicate: 'id > 1' }],
    grants: [
      grant('parent', b, named('t'), ['SELECT'], { effective: true, shareId: 's', columns: { include: ['id'] }, grantable: ['SELECT'] }),
      grant('child', customer.id, named('t'), ['SELECT'], { upstreamId: 'parent', grantorId: bAdmin.id, filterId: 'predicate' }),
    ],
  })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
})

test('T14 T15 a declared issuer outside the receiving account cannot consume its upstream grant', () => {
  const snapshot = sample({
    shares: [share],
    grants: [grant('account', b, named('t'), ['SELECT'], { grantable: ['SELECT'], shareId: 's' }),
      grant('wrong-issuer', customer.id, named('t'), ['SELECT'], { grantorId: ownerAdmin.id, upstreamId: 'account' })],
  })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
})

test('T17 T18 ordinary LF registration plus IAP blocks cross-account grants with known prerequisites', () => {
  const snapshot = sample({
    shares: [share],
    grants: [grant('compat', 'IAMAllowedPrincipals', named('t'), ['ALL']),
      grant('shared', customer.id, named('t'), ['SELECT'], { shareId: 's' })],
  })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  assert.equal(propose(snapshot, snapshot.grants[1], ownerAdmin, { producerVersion: 4 }).status, 'deny')
  snapshot.resources[2] = { ...tbl, registration: 'hybrid' }
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'allow')
})

test('T36 grants addressed to a UDF ARN retain their cross-account share gate', () => {
  const udfPrincipal = {
    id: 'udf-id', type: 'udf', account: b, arn: 'arn:aws:glue:us-east-1:222222222222:userDefinedFunction/db/function',
  }
  const regionalShare = { ...share, status: 'pending' }
  const snapshot = sample({
    principals: [...sample().principals, udfPrincipal], shares: [regionalShare],
    grants: [grant('by-arn', udfPrincipal.arn, named('t'), ['SELECT'], { shareId: regionalShare.id })],
  })
  assert.equal(can(snapshot, 't', 'SELECT', udfPrincipal), 'deny')
  regionalShare.status = 'accepted'
  assert.equal(can(snapshot, 't', 'SELECT', udfPrincipal), 'allow')
})

test('T02 T40 snapshots agree with GetTable when object or ancestor mapping is deleted', () => {
  const grants = [grant('old-grant', p.id, named('t'), ['SELECT'])]
  const query = { principalId: p.id, operation: { type: 'GetTable', targetId: 't' } }
  for (const resources of [
    [catalog, db, { ...tbl, lifecycle: 'deleted' }],
    [catalog, db, { ...tbl, status: 'missing' }],
    [catalog, { ...db, federation: 'redshiftDatashare', mappingStatus: 'deleted' }, tbl],
  ]) {
    const snapshot = sample({ resources, grants })
    assert.equal(can(snapshot, 't', 'SELECT'), 'deny')
    const result = simulate(snapshot, query)
    const table = result.resources.find(item => item.resource.id === 't')
    assert.equal(table.metadata.status, 'deny')
    assert.notEqual(table.permissions.SELECT?.status, 'allow')
    assert.equal(result.operation.status, 'deny')
  }
})

test('T13 #5 P2-1 / #7 P2-1 sharing is scoped to the actual table and availability', () => {
  const other = { ...tbl, id: 'other' }
  const shared = grant('named', customer.id, named('t'), ['SELECT'], { shareId: share.id })
  const snapshot = sample({ resources: [catalog, db, tbl, other], grants: [shared], shares: [{ ...share }] })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'allow')
  assert.equal(entry(snapshot, 't', customer).share.status, 'allow')
  assert.deepEqual(entry(snapshot, 't', customer).share.associatedShareIds, [share.id])
  snapshot.shares[0].resourceId = 'other'
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  assert.equal(entry(snapshot, 't', customer).share.status, 'deny')
  delete snapshot.shares[0].resourceId
  snapshot.shares[0].resourceIds = []
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  assert.equal(entry(snapshot, 't', customer).share.status, 'deny')
  snapshot.shares[0].resourceIds = ['other', 't']
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'allow')
  assert.ok(entry(snapshot, 't', customer).share.evidence.some(item => item.records?.includes(share.id)))
  snapshot.shares[0].status = 'revoked'
  shared.effective = true
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'deny')
  assert.equal(entry(snapshot, 't', customer).share.status, 'deny')
})

test('T15 #5 P2-1 a wildcard grant with an unscoped accepted share leaves coverage unknown', () => {
  const upstream = grant('account', b, allTables, ['SELECT'], { shareId: share.id, grantable: ['SELECT'] })
  const downstream = grant('delegated', customer.id, named('t'), ['SELECT'], { upstreamId: upstream.id, grantorId: bAdmin.id })
  const snapshot = sample({ grants: [upstream, downstream], shares: [{ ...share }] })
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'unknown')
  assert.equal(entry(snapshot, 't', customer).share.status, 'unknown')
  snapshot.shares[0].resourceId = 't'
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'allow')
  assert.equal(entry(snapshot, 't', customer).share.status, 'allow')
})

test('T29 #5 P2-5 wildcard table writes and partial SELECT conflict in both directions', () => {
  for (const selector of [allTables, { type: 'anyTable', catalogId: 'c' }, policy({ dept: ['sales'] })]) {
    const partial = grant('partial', p.id, named('t'), ['SELECT'], { columns: { include: ['id'] }, order: 2 })
    const write = grant('write', p.id, selector, ['INSERT'], { order: 1 })
    const snapshot = sample({ resources: [catalog, db, { ...tbl, tags: { dept: 'sales' } }], grants: [write] })
    assert.equal(propose(snapshot, partial, ownerAdmin).status, 'deny', selector.type)
    snapshot.grants = [partial]
    assert.equal(propose(snapshot, write, ownerAdmin).status, 'deny', selector.type)
    snapshot.grants = [partial, write]
    assert.equal(can(snapshot, 't', 'SELECT'), 'deny', selector.type)
    assert.equal(can(snapshot, 't', 'INSERT'), 'allow', selector.type)
  }
})

test('T17 #5 P2-6 / #7 P2-2 registered location mode has identical Hybrid consequences without duplicated table fields', () => {
  const table = { ...tbl, registration: undefined, locationUri: 's3://bucket/warehouse/table', locationId: 'leaf' }
  const parent = { id: 'prefix', prefix: 's3://bucket', mode: 'hybrid', region, account: a }
  const registered = { id: 'leaf', prefix: 's3://bucket/warehouse', mode: 'lf', region, account: a }
  const grants = [grant('compat', 'IAMAllowedPrincipals', named('t'), ['ALL'])]
  const snapshot = sample({ resources: [catalog, db, table], locations: [parent, registered], grants })
  const actual = entry(snapshot).hybrid
  assert.equal(actual.metadata, 'unknown')
  assert.equal(actual.storage, 'unknown')
  table.registration = 'lf'
  assert.deepEqual(entry(snapshot).hybrid, actual)
  delete table.registration
  delete table.locationId
  assert.deepEqual(entry(snapshot).hybrid, actual)
  table.registration = 'unregistered'
  const conflict = entry(snapshot).hybrid
  assert.equal(conflict.storage, 'unknown')
  assert.equal(conflict.metadata, 'unknown')
  assert.ok(conflict.evidence.some(item => item.kind === 'inputConflict' && item.records.includes(registered.id)))
  snapshot.shares = [{ ...share, resourceId: table.id }]
  grants.push(grant('shared', customer.id, named(table.id), ['SELECT'], { shareId: share.id }))
  assert.equal(can(snapshot, 't', 'SELECT', customer), 'unknown')
})

test('T11 #5 P2-12 / #7 P2-6 grant-option scopes survive JSON export apart from broader usable columns', () => {
  const table = { ...tbl, columns: tbl.columns.map(column => column.name === 'id' ? { ...column, tags: { dept: 'sales' } } : column) }
  const snapshot = sample({
    resources: [catalog, db, table],
    grants: [
      grant('usable', p.id, named('t'), ['SELECT']),
      grant('lf-tag-option', p.id, policy({ dept: ['sales'] }), ['SELECT'], { grantable: ['SELECT'] }),
      grant('disputed-option', p.id, named('t'), ['SELECT'], { grantable: ['SELECT'], columns: { include: ['total'] } }),
    ],
  })
  assert.deepEqual(new Set(selected(snapshot)), new Set(['id', 'total', 'secret']))
  const result = simulate(snapshot, { principalId: p.id })
  const option = result.resources.find(item => item.resource.id === 't').permissions.SELECT.grantable
  assert.equal(option.status, 'allow')
  assert.deepEqual(option.columns, ['id'])
  assert.deepEqual(option.scopes.map(({ status, columns, predicates }) => ({ status, columns, predicates })), [
    { status: 'allow', columns: ['id'], predicates: [] },
    { status: 'unknown', columns: ['total'], predicates: [] },
  ])
  assert.ok(option.scopes[0].evidence.some(item => item.records?.includes('lf-tag-option')))
  assert.ok(option.scopes[1].evidence.some(item => item.kind === 'documentConflict'))
  assert.equal(option.scopes[0].recipientScope.account, a)
  assert.ok(option.scopes[0].iamPrerequisites.some(item => item.action === 'lakeformation:GrantPermissions' && item.status === 'unknown'))
})

test('T22 #7 P2-4 grants recognize equivalent request attribute shapes without inventing missing values', () => {
  const snapshot = sample({ grants: [grant('abac', p.id, named('t'), ['ALTER'], { condition: { tags: { department: ['sales'] } } })] })
  for (const attributes of [{ 'context.iam.department': 'sales' }, { iam: { department: 'sales' } }]) {
    assert.equal(permission(entry(snapshot, 't', p, { context: { attributes } }), 'ALTER').status, 'allow')
  }
  assert.equal(permission(entry(snapshot, 't', p, { context: { attributes: {} } }), 'ALTER').status, 'unknown')
  assert.equal(permission(entry(snapshot, 't', p, { context: { attributes: { 'context.iam.department': null } } }), 'ALTER').status, 'deny')
})

test('T03 #6 P2-4 / #7 P2-7 malformed LF-Tag values and empty saved expressions do not grant SELECT', () => {
  const table = { ...tbl, tags: { department: 42 } }
  const snapshot = sample({ resources: [catalog, db, table], grants: [grant('tbac', p.id, policy({ department: ['42'] }), ['SELECT'])] })
  assert.notEqual(can(snapshot, 't', 'SELECT'), 'allow')
  for (const field of ['expression', 'tags', 'body']) {
    snapshot.expressions = [{ id: 'exp', catalogId: 'c', [field]: {} }]
    snapshot.grants[0].selector = { type: 'tagPolicy', resourceType: 'table', expressionId: 'exp' }
    assert.equal(can(snapshot, 't', 'SELECT'), 'unknown', field)
  }
})

test('T36 follows known Catalog ancestry with no redundant table or UDF catalogId', () => {
  const scopedTable = { ...tbl, catalogId: undefined }
  const udf = { ...tbl, id: 'u', type: 'udf', governanceMode: 'LAKE_FORMATION', principalId: 'function', defaultSelect: true, catalogId: undefined }
  const functionIdentity = { ...p, id: 'function', type: 'udf' }
  const snapshot = sample({ principals: [p, functionIdentity], resources: [catalog, db, scopedTable, udf] })
  assert.equal(can(snapshot, 't', 'SELECT', functionIdentity), 'allow')
})

test('T26 imported filtered ALL cannot produce whole-table access', () => {
  const snapshot = sample({ grants: [grant('unusable', p.id, named('t'), ['ALL'], { columns: { include: ['id'] } })] })
  assert.equal(can(snapshot, 't', 'ALL'), 'deny')
  assert.equal(can(snapshot, 't', 'INSERT'), 'deny')
})

test('grant, storage registration and share evidence export locale-neutral codes and raw parameters', () => {
  const shared = grant('shared', customer.id, named('t'), ['SELECT'], { shareId: share.id })
  const attribute = grant('attributes', p.id, named('t'), ['ALTER'], { condition: { tags: { 'dept-部門': ['sales'] } } })
  const snapshot = sample({ grants: [attribute, shared], shares: [{ ...share }] })
  const query = { principalId: p.id, context: { attributes: { 'dept-部門': 'sales' } } }
  const output = simulate(snapshot, query).resources.find(item => item.resource.id === 't')
  assert.equal(output.permissions.ALTER.status, 'allow')
  const attributeCheck = output.permissions.ALTER.evidence.find(item => item.code === 'grant.checkAttribute')
  assert.deepEqual(attributeCheck?.params, { key: 'dept-部門' })
  assert.ok(output.hybrid.evidence.some(item => item.code === 'fact.registrationLf'))
  const sharedTable = entry(snapshot, 't', customer)
  assert.equal(sharedTable.share.status, 'allow')
  assert.ok(sharedTable.share.evidence.some(item => item.code === 'fact.shareAvailable'))
  const evidence = [...output.permissions.ALTER.evidence, ...output.hybrid.evidence, ...sharedTable.share.evidence]
  assert.ok(evidence.every(item => typeof item.code === 'string' && item.params && !Object.hasOwn(item, 'message')))
})
