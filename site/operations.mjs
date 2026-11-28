import { isOrdinaryAthenaView, validateAttachmentColumns, validatePredicate } from './rows.mjs'
import { coversS3Path, deletedGlueObject, locationPath, locationsCovering, registrationFor, s3Path } from './resource-facts.mjs'
import { isTagExpression } from './lf-tag-input.mjs'
import { MAX_MATCH_LENGTH } from './matching.mjs'
import { evidenceId, recordIds } from './evidence.mjs'

const lf = 'https://docs.aws.amazon.com/lake-formation/latest/'
const glue = 'https://docs.aws.amazon.com/glue/latest/'
const athena = 'https://docs.aws.amazon.com/athena/latest/'
const emr = 'https://docs.aws.amazon.com/emr/latest/'
const source = {
  routes: lf + 'dg/resource-links-glue-apis.html',
  sharing: lf + 'dg/cross-account-permissions.html',
  region: lf + 'dg/x-region-considerations.html',
  glueIam: glue + 'dg/glue-specifying-resource-arns.html',
  metadata: lf + 'dg/access-control-metadata.html',
  encryption: glue + 'dg/encrypt-glue-data-catalog.html',
  shareEncryption: lf + 'dg/cross-account-prereqs.html',
  lakeStorage: lf + 'dg/access-control-underlying-data.html',
  lakeRole: lf + 'dg/storage-permissions.html',
  fileCredentials: lf + 'dg/accessing-s3-locations.html',
  redshift: lf + 'dg/notes-rs-datashare.html',
  position: lf + 'dg/access-control-underlying-data.html',
  athenaLimits: athena + 'ug/lf-athena-limitations.html',
  athenaSharing: athena + 'ug/lf-athena-limitations-cross-account.html',
  athenaIam: athena + 'APIReference/API_StartQueryExecution.html',
  identityCenter: athena + 'ug/workgroups-identity-center.html',
  glueSpark: glue + 'dg/security-lf-enable-considerations.html',
  view: lf + 'dg/working-with-views.html',
  fileEmr: emr + 'ManagementGuide/lake-formation-path-based-credential-vending.html',
  udf: lf + 'dg/governing-user-defined-functions.html',
  udfEmr: emr + 'ReleaseGuide/emr-spark-fgac-governed-udfs.html',
  expression: lf + 'APIReference/API_CreateLFTagExpression.html',
  updateExpression: lf + 'dg/TBAC-updating-expressions.html',
  rls: lf + 'dg/rls-policies-managing.html',
  rlsAttachments: lf + 'dg/rls-policies-about.html',
  rlsReferences: lf + 'dg/rls-policies-sql-support.html',
  grant: lf + 'dg/required-permissions-for-grant.html'
}

const statuses = new Set(['allow', 'deny', 'unknown'])
const linkTypes = new Set(['catalogLink', 'databaseLink', 'tableLink'])
const tableTypes = new Set(['table', 'tableLink', 'view'])
const skip = { status: 'notApplicable', evidence: [] }

function finding(id, status, message, url, records = [], rule = 'R8', kind) {
  const ids = recordIds(records)
  return {
    status,
    evidence: [{ id: evidenceId(id, ids, rule, status, message, url, kind), rule, message, records: ids, sources: url ? [{ url }] : [],
      kind: kind ?? (status === 'unknown' ? 'missingEvidence' : 'documented') }]
  }
}

function together(...checks) {
  const status = ['deny', 'unknown', 'allow'].find(value => checks.some(check => check.status === value)) ?? 'notApplicable'
  return { status, evidence: checks.flatMap(check => check.evidence) }
}

function either(checks, fallback) {
  if (!checks.length) return fallback
  const status = ['allow', 'unknown', 'deny'].find(value => checks.some(check => check.status === value)) ?? fallback.status
  return { status, evidence: checks.flatMap(check => check.evidence) }
}

function own(object, key) {
  return Object.hasOwn(object ?? {}, key) ? object[key] : undefined
}

function yesNo(value) {
  if (value === true) return 'allow'
  if (value === false) return 'deny'
  return 'unknown'
}

function complete(snapshot, collection, object) {
  const value = snapshot.completeness?.[collection]
  return (typeof value === 'string' ? value : own(value, object?.id) ?? own(value, object?.catalogId) ?? own(value, object?.account) ?? own(value, 'default')) === 'complete'
}

const columnsOf = object => object?.columns?.map(column => column.name)

export function evaluateOperation(snapshot, principal, operation, api, query = {}) {
  if (!operation?.type) return { ...skip, steps: [] }

  const resources = snapshot.resources ?? []
  const index = new Map(resources.map(object => [object.id, object]))
  for (const tag of snapshot.lfTags ?? []) {
    if (!index.has(tag.id)) index.set(tag.id, { ...index.get(tag.catalogId), ...tag, type: 'lfTag' })
  }
  const deleted = item => deletedGlueObject(snapshot, item, index)
  const registration = item => registrationFor(snapshot, item ?? {})
  const object = id => index.get(id)
  const identity = id => id === principal.id ? principal : snapshot.principals?.find(item => item.id === id)
  const parent = item => object(item?.parentId ?? item?.catalogId)
  const ancestry = item => {
    const chain = []
    const seen = new Set()
    let declaredCatalogId
    while (item && !seen.has(item.id)) {
      chain.push(item)
      seen.add(item.id)
      declaredCatalogId ??= item.catalogId
      item = parent(item) ?? (!item.parentId && !seen.has(declaredCatalogId) ? object(declaredCatalogId) : undefined)
    }
    return chain
  }
  const catalogOf = item => ancestry(item).find(ancestor => ancestor.type === 'catalog')
  const rootOf = item => ancestry(item).filter(ancestor => ancestor.type === 'catalog').at(-1)
  const datashare = item => ancestry(item).some(ancestor => ancestor.federation === 'redshiftDatashare')
  const region = query.region ?? operation.region ?? operation.rawTarget?.region
  const id = operation.targetId
  const type = operation.type
  const target = object(id)
  const principalId = principal.id
  const steps = []
  const details = {}
  const add = (stepId, decision) => {
    steps.push({ ...decision, id: stepId })
    return decision
  }
  const missing = (stepId, message, url, records) => finding(stepId, 'unknown', message, url, records)
  const unresolved = (stepId, recordId) => missing(stepId, '未采集该请求实际使用的对象。', source.routes, [recordId])
  const gate = (stepId, message, url, value, records = []) => {
    const supplied = own(operation.evidence, stepId)
    const observed = typeof supplied === 'string' ? supplied : supplied?.status
    const fact = yesNo(value)
    if (fact !== 'unknown' && ['allow', 'deny'].includes(observed) && observed !== fact) {
      return finding(stepId, 'unknown', '请求证据与快照中的已知事实冲突。', url, [...records, supplied?.id], 'R8', 'inputConflict')
    }
    const accepted = statuses.has(observed) || stepId === 's3AccessGrants' && observed === 'notApplicable'
    return finding(stepId, fact !== 'unknown' ? fact : accepted ? observed : 'unknown', message, url, [...records, supplied?.id])
  }
  const iam = (action, resource, actor = principalId, scope, account, context) => {
    const arn = typeof resource === 'string' ? resource : resource && (api.arn?.(resource) ?? resource.arn)
    if (!actor || !arn || arn.length > MAX_MATCH_LENGTH) {
      return missing('iam:' + (scope ?? action), '缺少可用于此 IAM 检查的身份或资源 ARN，或 ARN 超过长度限制。', source.glueIam, [actor, resource?.id])
    }
    return api.iam({ principalId: actor, action, resource: arn, resourceAccount: account ?? resource?.account,
      scope, context: context ?? operation.iamContext ?? query.context?.iam })
  }
  const permission = (item, action, actor = principalId, grantable = false) =>
    item ? api.permission(item.id, action, { principalId: actor, grantable }) :
      unresolved('lf:' + action, item?.id)

  const meta = (item, actor) => {
    if (!item) return unresolved('metadata')
    const gone = deleted(item)
    if (gone) return finding('metadata:' + item.id, 'deny', 'Glue 元数据对象或其祖先已删除。', source.routes, [item.id, gone.id], 'R6')
    const entry = api.entry(item.id, actor)
    if (entry?.hybrid?.metadata === 'iam') return {
      status: 'allow', evidence: entry.hybrid.evidence ?? [], columns: columnsOf(item), parameters: item.parameters ?? {}
    }
    if (entry?.hybrid?.metadata === 'unknown') return { status: 'unknown', evidence: entry.hybrid.evidence ?? [] }
    return entry?.metadata ?? unresolved('metadata:' + item.id, item.id)
  }
  const encryption = (item, actor) => {
    const key = item.encryption
    const kind = key?.type ?? key?.kind
    const crossAccount = identity(actor)?.account !== item.account
    const stepId = 'metadataEncryption:' + item.id
    if (kind === 'none') return finding(stepId, 'notApplicable', '该元数据对象创建时未加密。', source.encryption, [item.id], 'R6')
    if (kind === 'awsGlue' || kind === 'awsManaged') {
      return finding(stepId, crossAccount ? 'deny' : 'allow', '检查对象实际使用的 Glue 服务托管密钥。', source.shareEncryption, [item.id], 'R6')
    }
    if (kind !== 'customer') return gate(stepId, '未采集对象实际使用的元数据密钥。', source.encryption, undefined, [item.id])
    if (key.mode === 'direct') return iam('kms:Decrypt', key.keyArn, actor, stepId, key.keyAccount)
    if (key.mode !== 'delegated') return missing(stepId, '未采集元数据解密模式。', source.encryption, [item.id])
    return together(
      crossAccount ? gate('metadataDelegationCrossAccount:' + item.id, '检查跨账号 Glue 委托路径。', source.encryption, key.crossAccount, [item.id]) : skip,
      gate('metadataDelegationTrust:' + item.id, '检查 Glue 是否可代入委托解密角色。', source.encryption, key.trust, [item.id, key.roleId]),
      iam('kms:Decrypt', key.keyArn, key.roleId ?? null, stepId, key.keyAccount)
    )
  }
  const glueIam = (action, item, actor = principalId, options = {}) => {
    if (!item) return unresolved(action)
    const chain = ancestry(item)
    const descendants = options.descendants ? resources.filter(candidate =>
      !deleted(candidate) && candidate.id !== item.id && ancestry(candidate).some(ancestor => ancestor.id === item.id)) : []
    const applicable = [...chain, ...descendants]
    const checks = applicable.map(candidate => iam('glue:' + action, candidate, actor, options.scope))
    const catalog = chain.find(candidate => ['catalog', 'catalogLink'].includes(candidate.type))
    const needsDatabase = tableTypes.has(item.type) || item.type === 'udf'
    const hasDatabase = chain.some(candidate => ['database', 'databaseLink'].includes(candidate.type))
    const missingParent = chain.find(candidate => candidate.parentId && !object(candidate.parentId))
    const incompleteCatalog = chain.find(candidate => candidate.catalogId && !chain.some(ancestor => ancestor.id === candidate.catalogId))
    if (!catalog || needsDatabase && !hasDatabase || missingParent || incompleteCatalog) {
      checks.push(missing(action + ':ancestor', '未采集 Glue 请求所需的祖先对象。', source.glueIam,
        [item.id, missingParent?.parentId, incompleteCatalog?.catalogId]))
    }
    if (options.descendants && !complete(snapshot, 'resources', item)) {
      checks.push(gate('deleteDescendants:' + item.id, '未确认完整的 Glue 删除后代范围。', source.glueIam, undefined, [item.id]))
    }
    if (options.metadata) checks.push(...chain.map(candidate => encryption(candidate, actor)))
    return together(...checks)
  }
  const metadata = (item, action, actor = principalId) =>
    together(meta(item, actor), glueIam(action, item, actor, { metadata: true }))

  const routeLink = (link, action, actor = principalId) => {
    if (identity(actor)?.type === 'saml') return finding('samlLink:' + link.id, 'deny', 'SAML 主体不支持调用资源链接。', source.region, [link.id], 'R6')
    return metadata(link, action, actor)
  }
  const follow = link => {
    const result = object(link.targetId)
    const gone = deleted(result)
    const missingTarget = !result || gone
    const linked = linkTypes.has(result?.type)
    return {
      target: missingTarget || linked ? undefined : result,
      decision: linked ? finding('linkTarget:' + link.id, 'deny', '资源链接最多跟随一跳。', source.routes, [link.id, result.id], 'R6') :
        missingTarget ? finding('linkTarget:' + link.id, link.targetStatus === 'missing' || gone ? 'deny' : 'unknown',
          '资源链接目标不存在或未解析。', source.routes, [link.id, link.targetId, gone?.id], 'R6') :
          finding('linkTarget:' + link.id, 'allow', '已解析资源链接实际目标。', source.routes, [link.id, result.id], 'R6')
    }
  }
  const inContainer = (link, destination) => {
    const container = ancestry(link).find(item => item.type === 'catalogLink')
    if (!container) return skip
    const targetCatalog = catalogOf(destination)
    const status = container.targetId && targetCatalog ? (container.targetId === targetCatalog.id ? 'allow' : 'deny') : 'unknown'
    return finding('containerTarget:' + link.id, status, '容器内链接须指向同一目标 Catalog。', source.routes, [link.id, container.id, targetCatalog?.id], 'R6')
  }
  const getAcrossLink = (link, action, actor = principalId, fallback = false) => {
    const local = routeLink(link, action, actor)
    const routed = follow(link)
    const destination = together(routed.decision,
      routed.target ? together(inContainer(link, routed.target), metadata(routed.target, action, actor)) : skip)
    if (fallback && destination.status === 'deny' && local.status === 'allow') {
      return { target: link, decision: { status: 'allow', evidence: [...local.evidence, ...destination.evidence,
        ...finding('linkFallback:' + link.id, 'allow', '调用返回可见的库链接自身属性。', source.routes, [link.id], 'R6').evidence] } }
    }
    return { target: routed.target, decision: together(local, destination) }
  }

  const requestLocation = (path, scope, account = principal.account) => ({
    id: scope?.id, catalogId: catalogOf(scope)?.id, account: scope?.account ?? account,
    region: scope?.region ?? region, locationUri: path
  })
  const position = (item, database) => {
    const rawPath = operation.path ?? operation.location ?? operation.proposedResource?.locationUri ?? operation.proposedResource?.location
    if (rawPath === undefined) return skip
    const path = s3Path(rawPath)
    if (!path) return missing('position', 'S3 位置格式无法识别或超过长度限制。', source.position, [item?.id])
    const scope = requestLocation(path, item ?? database)
    const { location, mode, conflict, evidence } = registration(scope)
    if (conflict) return { status: 'unknown', evidence }
    if (mode === 'unregistered') return { status: 'allow', evidence }
    if (mode === 'unknown') return together({ status: 'notApplicable', evidence },
      gate('position', '未确认该位置注册模式。', source.position, undefined, [location?.id]))
    const parentLocation = type === 'CreateTable' ? database : type.includes('Partition') ? item : undefined
    if (coversS3Path(locationPath(parentLocation), path) && ['lf', 'hybrid'].includes(registration(parentLocation).mode)) {
      return finding('position', 'allow', '新位置在适用的已注册父对象位置下。', source.position, [location?.id, database?.id, item?.id])
    }
    return either(locationsCovering(snapshot, path, scope)
      .filter(candidate => ['lf', 'hybrid'].includes(registration(candidate).mode))
      .map(candidate => api.permission(candidate.id, 'DATA_LOCATION_ACCESS', { principalId })),
    missing('position', '未采集覆盖该位置的 DATA_LOCATION_ACCESS。', source.position, [location?.id]))
  }

  const listItem = (candidate, result) => ({
    id: candidate.id,
    targetId: result.target?.id,
    status: result.decision.status,
    evidence: result.decision.evidence,
    ...(result.decision.status === 'allow' && result.target ? {
      name: result.target.name, type: result.target.type,
      metadata: meta(result.target, principalId)
    } : {})
  })
  const scopeList = () => {
    const databaseList = type === 'GetDatabases'
    const apiUrl = glue + 'webapi/API_' + type + '.html#Glue-' + type + '-request-ResourceShareType'
    const shareType = operation.resourceShareType ?? 'LOCAL'
    if (!databaseList && shareType === 'FEDERATED') {
      const supplied = gate('listScope', 'SearchTables 的 FEDERATED 参数文档冲突。', apiUrl)
      supplied.evidence[0].kind = 'documentConflict'
      supplied.evidence[0].sources = [
        { url: apiUrl, quote: 'The allowable values are `FOREIGN` or `ALL`.', translation: '正文只列 FOREIGN 和 ALL。' },
        { url: apiUrl, quote: 'Valid Values: `FOREIGN | ALL | FEDERATED`', translation: '枚举另有 FEDERATED。' }
      ]
      return add('listScope', supplied)
    }
    if (!['LOCAL', 'FOREIGN', 'FEDERATED', 'ALL'].includes(shareType)) {
      return add('listScope', finding('listScope', 'deny', '不支持该 ResourceShareType 参数。', apiUrl))
    }
    const candidates = resources.filter(item => {
      if (deleted(item) || (region && region !== item.region) ||
        (databaseList ? !['database', 'databaseLink'].includes(item.type) : !tableTypes.has(item.type))) return false
      if (operation.catalogId && item.account === principal.account && catalogOf(item)?.id !== operation.catalogId) return false
      const local = item.account === principal.account
      if (shareType === 'LOCAL') return local
      if (shareType === 'FOREIGN') return !local
      if (shareType === 'FEDERATED') return !local && ancestry(item).some(ancestor => ancestor.federation)
      return true
    })
    const root = operation.catalogId ? object(operation.catalogId) : rootCatalog()
    const items = candidates.map(item => listItem(item, databaseList && item.type === 'databaseLink' ?
      getAcrossLink(item, type) : { target: item, decision: metadata(item, type) }))
    details.items = items.filter(item => item.status === 'allow')
    details.unresolvedItems = items.filter(item => item.status === 'unknown')
    add('listScope', finding('listScope', 'allow', '先按 ResourceShareType 选对象，再按 API 权限和链接规则过滤。', apiUrl, [root?.id], 'R6'))
    add('listRequest', glueIam(type, root))
    add('listItems', {
      status: details.unresolvedItems.length || !complete(snapshot, 'resources', root) ? 'unknown' : 'allow',
      evidence: items.flatMap(item => item.evidence)
    })
  }

  const routeGlue = (initial, inputDatabase) => {
    const checks = []
    const partition = type.includes('Partition')
    const tableOperation = type.includes('Table') || partition || type.includes('UserDefinedFunction')
    const creating = type.startsWith('Create') || type.startsWith('BatchCreate')
    const reading = type.startsWith('Get') || type.startsWith('BatchGet')
    const deleting = type.startsWith('Delete') || type.startsWith('BatchDelete')
    let item = initial
    let database = inputDatabase
    let viaDatabaseLink = false
    const creatingTableLink = type === 'CreateTable' && operation.proposedResource?.type === 'tableLink'
    if (principal.type === 'saml' && (linkTypes.has(item?.type) || linkTypes.has(database?.type) || linkTypes.has(operation.proposedResource?.type))) {
      return { decision: finding('samlLink', 'deny', 'SAML 主体不支持调用资源链接。', source.region, [item?.id, database?.id], 'R6') }
    }
    if (operation.databaseId && !inputDatabase && tableOperation) return { decision: unresolved('database', operation.databaseId) }
    if (tableOperation && operation.databaseId &&
      (!['database', 'databaseLink'].includes(database?.type) ||
        database.type === 'database' && item && item.id !== database.id && item.parentId !== database.id)) {
      return { decision: finding('databaseMismatch', 'deny', '目标不属于请求指定的 Glue 数据库。', source.routes,
        [database?.id, item?.id], 'R6', 'inputConflict') }
    }
    if (operation.catalogId) {
      const requestedCatalog = object(operation.catalogId)
      const localEntry = tableOperation ? database ?? item : item
      const actualCatalog = ancestry(localEntry).find(candidate => ['catalog', 'catalogLink'].includes(candidate.type))
      if (!requestedCatalog || localEntry && !actualCatalog) return { decision: unresolved('catalog', operation.catalogId) }
      if (!['catalog', 'catalogLink'].includes(requestedCatalog.type) || actualCatalog && requestedCatalog.id !== actualCatalog.id) {
        return { decision: finding('catalogMismatch', 'deny', '目标不属于请求指定的 Glue Catalog。', source.routes,
          [requestedCatalog.id, actualCatalog?.id, localEntry?.id], 'R6', 'inputConflict') }
      }
    }
    if (tableOperation && database?.type === 'databaseLink') {
      if (creatingTableLink || (!deleting && !reading && item?.type === 'tableLink')) {
        return { decision: finding('doubleLink', 'deny', '该 Glue 操作不支持此链接组合。', source.routes, [database.id, item?.id], 'R6') }
      }
      const link = database
      const routed = follow(link)
      checks.push(routeLink(link, type), routed.decision)
      if (!routed.target) return { decision: together(...checks) }
      database = routed.target
      viaDatabaseLink = true
      if (!item || item.id === link.id || item.parentId === link.id) {
        const name = operation.name ?? item?.name
        item = resources.find(candidate => candidate.parentId === database.id && candidate.name === name && !deleted(candidate))
      } else if (item.id !== database.id && item.parentId !== database.id) {
        return { decision: together(...checks,
          finding('linkDatabaseMismatch', 'deny', '所请求对象不在链接目标库内。', source.routes, [link.id, item.id], 'R6')) }
      }
      if (item?.type === 'tableLink' && partition && reading) return { decision: together(...checks), items: [] }
      if (item?.type === 'tableLink' && !reading && !deleting) {
        return { decision: together(...checks,
          finding('doubleLink', 'deny', '该 Glue 操作不支持同时经过库链接和表链接。', source.routes, [link.id, item.id], 'R6')) }
      }
    }
    if (type === 'GetDatabase' && item?.type === 'databaseLink') return getAcrossLink(item, type, principalId, true)
    if (type === 'GetTables' || type === 'GetUserDefinedFunctions') {
      if (!database) return { decision: together(...checks, unresolved(type, operation.databaseId ?? id)) }
      const udfs = type === 'GetUserDefinedFunctions'
      const candidates = resources.filter(candidate => !deleted(candidate) && candidate.parentId === database.id &&
        (udfs ? candidate.type === 'udf' : tableTypes.has(candidate.type)) &&
        (database.account === principal.account || candidate.type !== 'tableLink'))
      const items = candidates.map(candidate => listItem(candidate, !viaDatabaseLink && candidate.type === 'tableLink' ?
        getAcrossLink(candidate, type) : { target: candidate, decision: metadata(candidate, type) }))
      return {
        target: database,
        decision: together(...checks, metadata(database, type), {
          status: items.some(candidate => candidate.status === 'unknown') || !complete(snapshot, 'resources', database) ? 'unknown' : 'allow',
          evidence: items.flatMap(candidate => candidate.evidence)
        }),
        items: items.filter(candidate => candidate.status === 'allow'),
        unresolvedItems: items.filter(candidate => candidate.status === 'unknown')
      }
    }

    if (linkTypes.has(item?.type) && !viaDatabaseLink && (!deleting || partition) && !creating) {
      const routed = follow(item)
      checks.push(routeLink(item, type), routed.decision)
      if (!routed.target) return { decision: together(...checks) }
      checks.push(inContainer(item, routed.target))
      item = routed.target
    }

    if (creating && !partition) {
      const container = type === 'CreateDatabase' ? object(operation.catalogId) ?? item : database ?? parent(item)
      if (!container) return { decision: together(...checks, unresolved(type, operation.catalogId ?? id)) }
      const gone = deleted(container)
      if (gone) return { decision: together(...checks, finding('deletedContainer', 'deny', '创建目标或其祖先已删除。',
        source.routes, [container.id, gone.id], 'R6')) }
      if (type === 'CreateTable' && datashare(container)) checks.push(finding('datashareCreateTable', 'deny',
        'Redshift datashare 联邦库不允许新建 Glue 表。', source.redshift, [container.id], 'R6'))
      const requested = operation.proposedResource
      if (requested && creatingTableLink) checks.push(inContainer({ ...requested, parentId: container.id }, object(requested.targetId)))
      const newItem = requested && { ...requested, id: requested.id ?? 'proposed', parentId: container.id,
        catalogId: catalogOf(container)?.id, account: container.account, region: container.region }
      const action = { CreateDatabase: 'CREATE_DATABASE', CreateTable: 'CREATE_TABLE', CreateUserDefinedFunction: 'CREATE_TABLE' }[type]
      const containerPath = api.entry(container.id, principalId)?.hybrid?.metadata
      const authorization = containerPath === 'iam' ? skip :
        containerPath === 'unknown' ? missing('createPath', '未确认该 Glue 创建请求的 LF 或 IAM 路径。', source.metadata, [container.id]) :
        permission(container, action)
      return {
        target: newItem ?? container,
        decision: together(...checks, authorization, glueIam(type, newItem ?? container), position(newItem, container))
      }
    }

    if (!item) return { decision: together(...checks, unresolved(type, id)) }
    const gone = deleted(item)
    if (gone) return { decision: together(...checks, finding('deletedTarget', 'deny', '对象或其祖先已删除。', source.routes, [item.id, gone.id], 'R6')) }
    if (reading) return { target: item, decision: together(...checks, metadata(item, type)) }
    const drop = deleting && !partition
    const action = drop ? 'DROP' : 'ALTER'
    const hybrid = api.entry(item.id, principalId)?.hybrid?.metadata
    const authorization = hybrid === 'iam' ? skip :
      hybrid === 'unknown' ? missing('mutationPath', '未确认该 Glue 修改请求的 LF 或 IAM 路径。', source.metadata, [item.id]) :
      permission(item, action)
    const decision = together(...checks, authorization, glueIam(type, item, principalId, { descendants: drop && type === 'DeleteDatabase' && item.type === 'database' }),
      drop ? skip : position(item, database))
    return { target: item, decision }
  }

  const s3arn = path => path && 'arn:aws:s3:::' + path.slice(5)
  const kmsAccount = arn => arn?.startsWith('arn:') ? arn.split(':')[4] : undefined
  const storageIam = ({ path, arn, actor, account, encrypted, keyArn, keyAccount, scope, action }) => together(
    iam(action, arn ?? s3arn(path), actor, scope, account),
    keyArn ? iam(action === 's3:PutObject' ? 'kms:GenerateDataKey' : 'kms:Decrypt', keyArn, actor, scope + ':kms', keyAccount ?? kmsAccount(keyArn)) :
      encrypted === false ? skip :
        gate(scope + ':kms', '未采集此 S3 请求使用的密钥或无 KMS 加密的事实。', source.lakeRole)
  )
  const readWithCaller = (actor = principalId) => {
    const path = s3Path(operation.path, { exact: true })
    if (operation.path !== undefined && !path) return missing('callerStorage', 'S3 对象路径格式无法识别或超过长度限制。', source.lakeStorage)
    return storageIam({
      path, arn: operation.objectArn, actor, account: operation.bucketAccount,
      encrypted: operation.encrypted, keyArn: operation.keyArn, keyAccount: operation.keyAccount, scope: 'callerStorage',
      action: type === 'S3PutObject' || operation.access === 'WRITE' ? 's3:PutObject' : 's3:GetObject'
    })
  }
  const registeredRead = (item, location, actor, scope, path, action = 's3:GetObject') => storageIam({
    path, arn: operation.sourceObjectArn, actor, account: location?.bucketAccount ?? item.bucketAccount,
    encrypted: location?.encrypted ?? item.storageEncrypted, keyArn: location?.keyArn ?? item.storageKeyArn,
    keyAccount: location?.keyAccount, scope, action
  })

  const engineLink = (item, actor, link, { sameName = false, explicit = false, databaseLinks = false } = {}) => {
    const caller = identity(actor)
    if (!caller || !item) return unresolved('engineLink')
    const eligible = candidate => {
      if (!candidate || deleted(candidate) || candidate.account !== caller.account || region && candidate.region !== region) return false
      if (candidate.type === 'tableLink') return candidate.targetId === item.id && (!sameName || candidate.name === item.name)
      const database = parent(item)
      return databaseLinks && candidate.type === 'databaseLink' && database?.type === 'database' &&
        candidate.targetId === database.id && !deleted(database)
    }
    const candidates = explicit ? (eligible(link) ? [link] : []) :
      resources.filter(eligible)
    if (!candidates.length) {
      const resolved = explicit && !!link || complete(snapshot, 'resources', caller)
      return finding('engineLink:' + item.id, resolved ? 'deny' : 'unknown',
        sameName ? '该引擎请求需要本地同名资源链接。' : '该引擎请求需要可读的本地资源链接。',
        sameName ? (type === 'GlueSparkSelect' ? source.glueSpark : source.athenaSharing) : source.routes, [item.id, link?.id], 'R6')
    }
    return either(candidates.map(candidate => together(routeLink(candidate, 'GetTable', actor), inContainer(candidate, item))), unresolved('engineLink', item.id))
  }

  const selection = (item, actor, requested, conditions = [], ignoreDcf = false) => {
    const entry = api.entry(item.id, actor)
    if (!entry) return unresolved('source', item.id)
    if (entry.hybrid?.metadata === 'unknown') return missing('source:' + item.id,
      '未确认该表的 LF 或 IAM 元数据授权路径。', source.metadata, [item.id])
    if (entry.hybrid?.metadata === 'iam') {
      const names = columnsOf(item)
      if (!names && (conditions.length || requested?.length)) return missing('columns:' + item.id, '未采集 IAM 路径的源表 schema。', source.metadata, [item.id])
      const missingColumns = [...(requested ?? []), ...conditions].filter(column => column !== '*' && !names?.includes(column))
      return finding('source:' + item.id, missingColumns.length ? 'deny' : 'allow',
        missingColumns.length ? '查询引用的列不在源表 schema 中。' : '源表元数据使用 Glue IAM 路径。',
        source.metadata, [item.id])
    }
    const select = permission(item, 'SELECT', actor)
    if (select.status === 'deny') return select
    const rows = api.rows(item.id, actor, ignoreDcf ? { ignoreDcf: true } : undefined)
    const projection = requested ?? ['*']
    const needsStar = projection.includes('*') || conditions.includes('*')
    const visible = entry.metadata?.columns
    const names = [...new Set([...projection, ...conditions].filter(name => name !== '*'))]
    if (needsStar && !visible?.length) return together(select, missing('projection:' + item.id,
      '无法用可见 schema 展开星号。', source.athenaLimits, [item.id]))
    if (needsStar) names.push(...visible)
    return together(select, ...[...new Set(names)].map(name => own(rows?.columns, name) ??
      finding('column:' + item.id + ':' + name, columnsOf(item) ? 'deny' : 'unknown',
        '查询引用的列缺少已确认的 SELECT。', source.metadata, [item.id], 'R4')))
  }
  const shareEvidence = (item, actor) => {
    const share = api.entry(item.id, actor)?.share
    const decision = finding('viewShare:' + item.id, share?.status ?? 'unknown',
      '普通跨账号 Athena 视图要求底表参与当前共享。', source.athenaSharing, [item.id], 'R6')
    return { ...decision, evidence: [...decision.evidence, ...(share?.evidence ?? [])] }
  }

  const viewSources = (view, actor) => {
    const ordinary = isOrdinaryAthenaView(view)
    const securityDefiner = ['securityDefiner', 'definer'].includes(view.viewType)
    if (!ordinary && !securityDefiner) return { decision: gate('viewType', '未确认视图使用 invoker 或 SECURITY DEFINER。', source.view, undefined, [view.id]), bases: [] }
    const checks = []
    const bases = []
    const baseActor = securityDefiner ? view.definerId : actor
    if (securityDefiner) checks.push(
      gate('viewDefinerTrust', '检查定义角色信任及服务代入。', source.view, view.definerTrust, [view.id, baseActor]),
      gate('viewEngine', '检查引擎和视图方言兼容。', source.view, view.engineSupported, [view.id])
    )
    if (!identity(baseActor) || !Array.isArray(view.baseTables) || !view.baseTables.length) {
      return { decision: together(...checks, gate('viewPlan', '未采集视图底表、字段计划或定义角色。', source.view, undefined, [view.id, baseActor])), bases }
    }
    const foreign = ordinary && view.account !== identity(actor)?.account
    for (const reference of view.baseTables) {
      const base = object(typeof reference === 'string' ? reference : reference.tableId)
      if (!base) {
        checks.push(unresolved('viewBase', typeof reference === 'string' ? reference : reference.tableId))
        continue
      }
      bases.push({ item: base, actor: baseActor, ignoreDcf: ordinary })
      if (foreign) checks.push(
        shareEvidence(base, baseActor),
        engineLink(base, baseActor, object(reference.linkId), { sameName: true, explicit: reference.linkId !== undefined })
      )
      checks.push(metadata(base, 'GetTable', baseActor),
        reference.columns ? selection(base, baseActor, reference.columns, reference.conditionColumns, ordinary) :
          gate('viewColumns:' + base.id, '未采集视图访问的底表字段。', source.view, undefined, [view.id, base.id]))
    }
    return { decision: together(...checks), bases }
  }

  const dataAvailability = item => {
    const gone = deleted(item)
    if (gone) return finding('sourceLifecycle:' + item.id, 'deny', 'Glue 对象或其祖先已删除。', source.routes, [item.id, gone.id], 'R6')
    if (!datashare(item)) return skip
    const chain = ancestry(item).filter(candidate => ['table', 'database'].includes(candidate.type))
    const vanished = chain.find(candidate => ['deleted', 'missing'].includes(candidate.sourceStatus) || candidate.sourceExists === false)
    if (vanished) return finding('sourceLifecycle:' + item.id, 'deny', 'Redshift 源对象不存在，Glue 映射及权限保留。', source.redshift, [item.id, vanished.id], 'R6')
    const observed = chain.every(candidate => ['active', 'available', 'recreated'].includes(candidate.sourceStatus) || candidate.sourceExists === true)
    return gate('sourceLifecycle:' + item.id, '检查 Redshift 源对象及 Glue 映射生命周期。', source.redshift, observed ? true : undefined, [item.id])
  }

  const sourceStorage = (item, actor, iamActor, ignoreDcf = false) => {
    const entry = api.entry(item.id, actor)
    const registrationInfo = registration(item)
    const { mode, location, conflict, evidence } = registrationInfo
    const sourcePath = s3Path(operation.sourcePath, { exact: true })
    if (operation.sourcePath !== undefined && !sourcePath) return {
      storage: missing('sourceStorage:' + item.id, 'S3 源对象路径格式无法识别或超过长度限制。', source.lakeStorage, [item.id])
    }
    const path = sourcePath ?? registrationInfo.path
    if (conflict) return { storage: { status: 'unknown', evidence } }
    const storagePath = entry?.hybrid?.storage ?? ({ lf: 'lf', unregistered: 'iam' })[mode]
    if (storagePath === 'iam') {
      const direct = registeredRead(item, undefined, iamActor, 'sourceStorage', path)
      const constrained = entry?.select?.some(clause => clause.status === 'allow' && (clause.partial || clause.predicates?.length)) ||
        api.rows(item.id, actor)?.rls?.status === 'active'
      if (entry?.hybrid?.metadata === 'lf' && constrained) {
        details.filterEnforcement = 'unknown'
        direct.evidence.push(...finding('directStorageFilters:' + item.id, 'unknown',
          '执行身份直连 S3，无法由 LF 元数据据此确认行列过滤生效。', source.lakeStorage, [item.id]).evidence)
      }
      return { storage: direct }
    }
    const getDataAccess = iam('lakeformation:GetDataAccess', '*', iamActor, 'getDataAccess')
    if (storagePath !== 'lf') return {
      storage: together({ ...skip, evidence },
        gate('sourceStorage:' + item.id, '未确认源数据实际使用注册角色或执行身份。', source.lakeStorage, undefined, [item.id]))
    }
    const rls = api.rows(item.id, actor)?.rls
    const schema = columnsOf(item)
    const clauses = entry?.select ?? []
    const plainFullTable = clauses.some(clause => clause.status === 'allow' && !clause.partial && !clause.predicates?.length &&
      schema?.every(name => clause.columns?.includes(name)))
    const filtered = (!ignoreDcf && !plainFullTable && clauses.some(clause => clause.status === 'allow' && clause.predicates?.length)) ||
      rls?.status === 'active'
    const planning = filtered && type === 'AthenaSelect' ? together(
      ...['StartQueryPlanning', 'GetQueryState', 'GetWorkUnits', 'GetWorkUnitResults'].map(action =>
        iam('lakeformation:' + action, '*', iamActor, 'queryPlanning')),
      gate('fineGrainedEngine:' + item.id, '检查 Athena 版本能否执行适用的行或单元格过滤。',
        source.athenaLimits, operation.engineVersion === 3 || operation.engineVersion === '3' ? true : undefined, [item.id])
    ) : type === 'AthenaSelect' && (rls?.status === 'unknown' ||
      !ignoreDcf && !plainFullTable && clauses.some(clause => clause.status === 'unknown' && clause.predicates?.length)) ?
      gate('queryPlanning:' + item.id, '过滤范围未确认，查询规划前提仍待定。', source.athenaLimits, undefined, [item.id]) : skip
    const registrationActor = location?.registrationRoleId ?? location?.roleId ?? item.registrationRoleId
    return {
      getDataAccess, planning,
      storage: together(
        registeredRead(item, location, registrationActor ?? null, 'registrationStorage', path),
        gate('registrationRoleTrust:' + item.id, '检查注册角色的 Lake Formation 信任路径。', source.lakeRole,
          location?.roleTrust ?? item.registrationRoleTrust, [item.id, location?.id, registrationActor])
      )
    }
  }

  const evaluateQuery = () => {
    const isAthena = type === 'AthenaSelect'
    const isGlue = type === 'GlueSparkSelect'
    const mode = operation.workgroupMode ?? 'iam'
    const iamActor = isAthena ? principalId : operation.executionPrincipalId ?? null
    let actor = isAthena && ['iamPropagation', 'identityCenter'].includes(mode) ? operation.propagationPrincipalId : iamActor
    if (!identity(actor)) actor = null
    const requestedDatabase = object(operation.databaseId)
    let link = object(operation.linkId) ?? (operation.linkId === undefined && requestedDatabase?.type === 'databaseLink' ? requestedDatabase : undefined)
    let item = target
    if (item?.type === 'tableLink') {
      link = item
      const origin = follow(item)
      add('target', origin.decision)
      item = origin.target
    }
    details.targetId = item?.id
    const foreign = item && identity(actor)?.account && item.account !== identity(actor).account
    const ordinaryView = item?.type === 'view' && isOrdinaryAthenaView(item)
    const needsSameName = ordinaryView || isGlue && operation.mode === 'fgac'
    const explicitLink = operation.linkId !== undefined || target?.type === 'tableLink' || requestedDatabase?.type === 'databaseLink'
    const directExternalCatalog = isAthena && operation.externalCatalogArn && !ordinaryView
    if (actor && item && explicitLink && !link) {
      add('engineLink', unresolved('engineLink', operation.linkId))
    } else if (actor && item && (link || foreign && (isAthena && !directExternalCatalog || isGlue && needsSameName))) {
      add('engineLink', engineLink(item, actor, link, {
        sameName: needsSameName, explicit: explicitLink, databaseLinks: isAthena && item.type === 'table'
      }))
    }
    const referenced = item?.type === 'view' && actor ? viewSources(item, actor) : { decision: skip, bases: [] }
    if (item && actor) {
      const data = together(dataAvailability(item), selection(item, actor, operation.columns, operation.conditionColumns), referenced.decision)
      add('source', data)
      details.source = data
      add('sourceMetadata', metadata(item, 'GetTable', actor))
      if (ordinaryView) {
        const rowActor = referenced.bases[0]?.actor ?? actor
        const baseRowsUncertain = referenced.bases.some(base => api.rows(base.item.id, rowActor)?.rls?.status !== 'absent')
        const proof = gate('viewRange', '按已知视图逻辑与适用过滤评价结果，不沿用底表 DCF。', source.athenaLimits,
          (item.viewRangeKnown === true || item.viewPredicate) && !baseRowsUncertain ? true : undefined, [item.id])
        const rows = proof.status === 'allow' ? api.rows(item.id, actor) : undefined
        details.viewRange = { ...proof, ...(rows ? { columns: rows.columns, samples: rows.samples } : {}) }
      }
    } else {
      add('source', unresolved('source', item?.id ?? id))
    }
    if (item && type === 'SpectrumSelect' && region && item.region !== region) {
      add('engineRegion', finding('engineRegion', 'deny', 'Spectrum 不支持在此请求中查询跨区资源链接。', source.region, [link?.id, item.id], 'R6'))
    }
    if (isAthena && item && datashare(item)) {
      add('engine', finding('athenaDatashare', 'deny', 'Athena 不支持查询 Redshift datashare 联邦映射。', source.redshift, [item.id], 'R6'))
    } else if (!isAthena) {
      add('engine', gate('engine', '检查请求的作业模式、版本和其它引擎前提。', isGlue ? source.glueSpark : source.lakeStorage))
    }

    const inputs = item?.type === 'view' ? referenced.bases : item && actor ? [{ item, actor }] : []
    const checks = inputs.map(input => sourceStorage(input.item, input.actor, isAthena && mode !== 'iam' ? input.actor : iamActor, input.ignoreDcf))
    const getDataAccess = checks.flatMap(check => check.getDataAccess ? [check.getDataAccess] : [])
    const planning = checks.flatMap(check => check.planning ? [check.planning] : [])
    if (getDataAccess.length) add('getDataAccess', together(...getDataAccess))
    if (planning.some(check => check.status !== 'notApplicable')) add('queryPlanning', together(...planning))
    if (checks.length) add('sourceStorage', together(...checks.map(check => check.storage)))
    if (isAthena) evaluateAthenaRequest(mode, actor, item, checks, link)
  }

  const athenaDefaultDatabase = (actor, item, link) => {
    const workgroupRegion = typeof operation.workgroupArn === 'string' && operation.workgroupArn.startsWith('arn:') ?
      operation.workgroupArn.split(':')[3] : undefined
    const requestRegion = region ?? workgroupRegion ?? link?.region ?? (item.account === principal.account ? item.region : undefined)
    const localEntry = link ?? (item.account === principal.account ? item : undefined)
    const requestCatalog = catalogOf(localEntry) ?? rootCatalog({ account: principal.account, region: requestRegion })
    const specifiedCatalog = object(operation.defaultCatalogId)
    if (operation.defaultCatalogId !== undefined && !specifiedCatalog) {
      return unresolved('defaultDatabaseCatalog', operation.defaultCatalogId)
    }
    if (specifiedCatalog && requestCatalog && specifiedCatalog.id !== requestCatalog.id) {
      return finding('defaultDatabaseScope', 'deny', '指定的默认 Catalog 与 Athena 查询实际使用的 Catalog 不一致。',
        source.athenaLimits, [requestCatalog.id, specifiedCatalog.id], 'R8', 'inputConflict')
    }
    const expectedCatalog = requestCatalog ?? specifiedCatalog
    if (expectedCatalog && (expectedCatalog.type !== 'catalog' || expectedCatalog.account !== principal.account ||
      requestRegion && expectedCatalog.region !== requestRegion)) {
      return finding('defaultDatabaseScope', 'deny', '指定的默认 Catalog 不属于该 Athena 请求的账号和区域。',
        source.athenaLimits, [expectedCatalog.id], 'R8', 'inputConflict')
    }
    const inScope = candidate => candidate?.type === 'database' && candidate.name === 'default' &&
      candidate.account === principal.account && (!requestRegion || candidate.region === requestRegion) &&
      (!expectedCatalog || catalogOf(candidate)?.id === expectedCatalog.id)
    const selected = object(operation.defaultDatabaseId)
    if (selected && !inScope(selected)) {
      return finding('defaultDatabaseScope', 'deny', '指定的数据库不是该 Athena 请求账号、区域和 Catalog 中的 default 库。',
        source.athenaLimits, [selected.id, expectedCatalog?.id], 'R8', 'inputConflict')
    }
    if (!expectedCatalog || !actor) return unresolved('defaultDatabase', operation.defaultDatabaseId)
    const candidates = operation.defaultDatabaseId ? (selected ? [selected] : []) : resources.filter(inScope)
    if (candidates.length !== 1) return unresolved('defaultDatabase', operation.defaultDatabaseId)
    const actual = candidates[0]
    return together(permission(actual, 'DESCRIBE', actor), metadata(actual, 'GetDatabase', actor))
  }

  const evaluateAthenaRequest = (mode, actor, item, checks, link) => {
    if (['iam', 'iamPropagation'].includes(mode)) {
      add('startQuery', iam('athena:StartQueryExecution', operation.workgroupArn, principalId, 'startQuery', operation.workgroupAccount))
      if (mode === 'iamPropagation') add('identityPropagation', gate('identityPropagation', '检查 IAM 工作组的身份传播映射。',
        source.identityCenter, actor ? true : undefined, [actor]))
    } else if (mode === 'identityCenter') {
      for (const [stepId, message] of Object.entries({
        applicationAssignment: '检查 IAM Identity Center 应用或工作组分配。',
        identityPropagation: '检查可信身份传播。',
        identityCenterIntegration: '检查 Lake Formation 的 IAM Identity Center 集成。',
        identityCenterEntrypoint: '检查调用入口和所在区域。',
        identityCenterServiceRole: '检查工作组服务角色及信任。'
      })) add(stepId, gate(stepId, message, source.identityCenter))
    } else {
      add('workgroupMode', gate('workgroupMode', '未识别 Athena 工作组身份模式。', source.identityCenter))
    }
    if (operation.externalCatalogArn) add('externalCatalog',
      iam('athena:GetDataCatalog', operation.externalCatalogArn, principalId, 'externalCatalog', operation.externalCatalogAccount))
    if (item && (checks.some(check => check.getDataAccess) || operation.defaultDatabaseId || operation.defaultDatabaseRequired === true)) {
      add('defaultDatabase', athenaDefaultDatabase(actor, item, link))
    }
    if (mode === 'identityCenter') {
      add('resultAccessGrants', gate('resultAccessGrants', '检查 IAM Identity Center 模式的结果位置和适用 S3 Access Grants。',
        source.identityCenter))
    } else if (operation.resultMode === 's3') {
      const path = s3Path(operation.resultPath ?? operation.resultArn)
      const resultRegistration = registration(requestLocation(path, undefined, operation.resultBucketAccount))
      const resultIam = storageIam({
        path, arn: operation.resultArn, actor: operation.resultPrincipalId ?? principalId,
        account: operation.resultBucketAccount, encrypted: operation.resultEncrypted, keyArn: operation.resultKeyArn,
        scope: 'resultStorage', action: 's3:PutObject'
      })
      const bucketArn = operation.resultBucketArn ?? (path && s3arn(path).split('/')[0])
      add('resultStorage', together(resultIam,
        iam('s3:GetBucketLocation', bucketArn, operation.resultPrincipalId ?? principalId, 'resultStorage', operation.resultBucketAccount),
        operation.resultPath !== undefined && !path ?
          missing('resultLocation', 'S3 结果路径格式无法识别或超过长度限制。', source.athenaLimits) :
          resultRegistration.conflict ? { status: 'unknown', evidence: resultRegistration.evidence } :
          gate('resultLocation', 'Athena S3 结果位置不能注册到 Lake Formation。', source.athenaLimits,
            resultRegistration.mode === 'unknown' ? undefined : resultRegistration.mode === 'unregistered',
            [resultRegistration.location?.id])
      ))
    } else {
      add('resultConfiguration', gate('resultConfiguration', operation.resultMode === 'managed' ?
        '检查托管查询结果配置及相关密钥。' : '未采集查询结果存储方式。', source.athenaLimits))
    }
    if (operation.readResults === true) {
      details.resultRead = iam(operation.streamResults ? 'athena:GetQueryResultsStream' : 'athena:GetQueryResults',
        operation.workgroupArn, principalId, 'resultRead', operation.workgroupAccount)
    }
  }

  const fullFilePermission = (table, actor) => {
    const entry = api.entry(table.id, actor)
    const schema = columnsOf(table)
    const clauses = entry?.select ?? []
    const full = clauses.filter(clause => !clause.partial && !clause.predicates?.length &&
      Array.isArray(schema) && schema.length && schema.every(name => clause.columns?.includes(name)))
    const superPath = full.find(clause => clause.status === 'allow' && clause.super)
    const fullRead = full.find(clause => clause.status === 'allow')
    const canSelect = permission(table, 'SELECT', actor)
    const rls = api.rows(table.id, actor)?.rls
    const localSuper = superPath && identity(actor)?.account === table.account
    if (localSuper || fullRead && rls?.status === 'absent') {
      const credential = superPath ? 'READWRITE' : 'READ'
      return {
        credential,
        decision: together(
          { ...allowClause(superPath ?? fullRead) },
          finding('filePermission', credential === 'READ' && operation.access === 'WRITE' ? 'deny' : 'allow',
            '全表无过滤 SELECT 允许 READ，整表 SUPER 允许 READWRITE。', source.fileCredentials, [table.id])
        )
      }
    }
    const uncertain = !schema || canSelect.status === 'unknown' ||
      full.some(clause => clause.status === 'unknown') || fullRead && rls?.status !== 'active' ||
      (entry?.missing?.status === 'unknown' || entry?.missing === 'unknown')
    return { decision: together(canSelect, finding('filePermission', uncertain ? 'unknown' : 'deny',
      '文件发证需要全表无过滤 SELECT 或整表 SUPER。', source.fileCredentials, [table.id])) }
  }
  const allowClause = clause => ({ status: 'allow', evidence: clause.evidence ?? [] })

  const fileVending = (actor = principalId) => {
    const checks = []
    const check = (stepId, decision) => {
      checks.push({ ...decision, id: stepId })
      return decision
    }
    const finish = (table, credential) => {
      const result = together(...checks)
      return { ...result, steps: checks, targetId: table?.id, ...(result.status === 'allow' ? { credential } : {}) }
    }
    const path = s3Path(operation.path)
    if (!path) {
      check('filePath', unresolved('filePath'))
      return finish()
    }
    const tables = resources.filter(item => item.type === 'table' && !deleted(item) && coversS3Path(locationPath(item), path) &&
      (!region || item.region === region || item.id === target?.id || item.id === target?.targetId))
      .sort((a, b) => locationPath(b).length - locationPath(a).length)
    const table = tables[0]
    if (!table) {
      const knownForeignRegion = resources.some(item => item.type === 'table' && !deleted(item) &&
        coversS3Path(locationPath(item), path) && region && item.region !== region)
      check('filePath', finding('filePath', knownForeignRegion || complete(snapshot, 'resources', principal) ? 'deny' : 'unknown',
        knownForeignRegion ? '不支持跨区文件发证。' : '未找到与该路径匹配的注册表主位置。', source.fileCredentials, [id]))
      return finish()
    }
    if (tables[1] && locationPath(tables[1]) === locationPath(table)) {
      check('filePath', finding('filePath', 'deny', '同一个 S3 主位置对应多张表，无法发证。', source.fileCredentials,
        tables.filter(item => locationPath(item) === locationPath(table)).map(item => item.id), 'R8', 'inputConflict'))
      return finish()
    }
    check('filePath', finding('filePath', 'allow', '使用最接近文件路径的表主位置。', source.fileCredentials, [table.id]))
    if (target && target.id !== table.id && target.targetId !== table.id) {
      check('fileTarget', finding('fileTarget', 'deny', '请求目标与该 S3 路径对应的表不符。', source.fileCredentials, [id, table.id]))
    }
    if (actor && table.account !== identity(actor)?.account) {
      check('fileLink', engineLink(table, actor, target?.type === 'tableLink' ? target : object(operation.linkId),
        { explicit: target?.type === 'tableLink' || operation.linkId !== undefined }))
    }
    check('fileRegion', gate('fileRegion', '检查文件发证请求和表位于同一区域。', source.fileCredentials, region ? region === table.region : undefined, [table.id]))
    const registrationInfo = registration(table)
    const { location, mode, conflict, evidence } = registrationInfo
    const enabled = mode === 'lf' ? true :
      mode === 'hybrid' ? api.entry(table.id, actor)?.hybrid?.storage === 'lf' ? true :
        api.entry(table.id, actor)?.hybrid?.storage === 'iam' ? false : undefined :
        mode === 'unregistered' ? false : undefined
    check('fileRegistration', conflict ? { status: 'unknown', evidence } : together({ ...skip, evidence },
      gate('fileRegistration', '检查表主位置的 Lake Formation 注册状态。', source.fileCredentials, enabled, [table.id, location?.id])))
    check('ownerRegistration', gate('ownerRegistration', 'S3 路径必须明确按 bucket 所有者账号注册。', source.fileCredentials,
      location?.ownerRegistered, [table.id, location?.id]))
    check('fta', gate('fta', '检查 Application Integration Full Table Access。', source.fileCredentials, operation.fta ?? location?.fta, [table.id]))
    const format = table.format?.toLowerCase()
    check('fileClient', gate('fileClient', '检查客户端、表格式及作业模式能否使用文件发证。', source.fileCredentials,
      type === 'EmrS3GetObject' && operation.mode === 'fgac' || format === 'iceberg' ? false :
        ['hive', 'hudi', 'delta', 'deltalake'].includes(format) ? true : undefined, [table.id]))
    check('getDataAccess', iam('lakeformation:GetDataAccess', '*', actor, 'getDataAccess'))
    const range = fullFilePermission(table, actor)
    check('filePermission', range.decision)
    const registrationActor = location?.registrationRoleId ?? location?.roleId ?? table.registrationRoleId
    check('registrationStorage', together(
      registeredRead(table, location, registrationActor ?? null, 'registrationStorage', s3Path(operation.path, { exact: true }),
        operation.access === 'WRITE' ? 's3:PutObject' : 's3:GetObject'),
      gate('registrationRoleTrust:' + table.id, '检查注册角色的 Lake Formation 信任路径。', source.lakeRole,
        location?.roleTrust ?? table.registrationRoleTrust, [table.id, location?.id, registrationActor])
    ))
    return finish(table, range.credential)
  }

  const emrFiles = () => {
    const actor = operation.executionPrincipalId ?? null
    const properties = operation.sparkProperties
    const configured = operation.lakeFormationPlugin ?? own(properties, 'fs.s3a.lakeformation.access.grants.enabled') ?? false
    const fallback = operation.fallbackToIam ?? own(properties, 'fs.s3a.lakeformation.access.grants.fallback.to.iam') ?? false
    const enabled = configured === true || typeof configured === 'string' && configured.toLowerCase() === 'true'
    const fallbackEnabled = fallback === true || typeof fallback === 'string' && fallback.toLowerCase() === 'true'
    if (!enabled || operation.accessPath === 'table') {
      details.vending = { status: 'notApplicable', steps: [], evidence: [] }
      const accessGrants = gate('s3AccessGrants', '检查未启用 LF 文件发证的实际 S3 Access Grants 路径。', source.fileEmr)
      if (operation.s3AccessGrantsConfigured === true && accessGrants.status !== 'notApplicable') {
        add('finalAccess', accessGrants)
      } else {
        add('finalAccess', operation.accessPath === 'table' ?
          gate('tableNameAccess', '按表名读取使用该作业的表级访问路径。', source.fileEmr) : readWithCaller(actor))
      }
      return
    }
    const version = /^(?:emr-(?:spark-)?)?(\d+)\.(\d+)\.\d+$/.exec(String(operation.engineVersion ?? ''))
    const supported = version ? Number(version[1]) > 7 || Number(version[1]) === 7 && Number(version[2]) >= 13 : undefined
    const versionCheck = supported === false ?
      finding('emrPluginVersion', 'deny', 'EMR 的 LF 文件路径插件要求版本 7.13.0 或更高。', source.fileEmr) :
      gate('emrPluginVersion', '检查 EMR 版本是否支持 LF 文件路径插件。', source.fileEmr, supported)
    add('emrPluginVersion', versionCheck)
    if (versionCheck.status !== 'allow') {
      details.vending = { ...versionCheck, steps: [] }
      add('finalAccess', versionCheck)
      return
    }
    details.vending = fileVending(actor)
    const vending = details.vending
    if (vending.status !== 'deny' || !fallbackEnabled) {
      add('finalAccess', vending)
      return
    }
    const access = gate('s3AccessGrants', 'LF 拒绝后，检查 S3 Access Grants 是否可提供凭证。', source.fileEmr,
      operation.s3AccessGrantsConfigured === false ? false : undefined)
    const final = access.status === 'deny' || access.status === 'notApplicable' ? readWithCaller(actor) : access
    add('finalAccess', { ...final, evidence: [...vending.evidence, ...access.evidence, ...(final === access ? [] : final.evidence)] })
  }

  const rootCatalog = item => {
    const root = rootOf(item)
    if (root) return !root.parentId && (!root.catalogId || root.catalogId === root.id) ? root : undefined
    if (item?.parentId || item?.catalogId) return undefined
    const candidates = resources.filter(candidate => candidate.type === 'catalog' && !candidate.parentId &&
      (!candidate.catalogId || candidate.catalogId === candidate.id) && candidate.account === (item?.account ?? principal.account) &&
      (!(item?.region ?? region) || candidate.region === (item?.region ?? region)) && !deleted(candidate))
    return candidates.length === 1 ? candidates[0] : undefined
  }
  const lfIam = action => iam('lakeformation:' + action, '*')
  const tagChecks = (expression, action, owner) => {
    if (!owner?.account || !owner.region) return unresolved('tagCatalog', owner?.id)
    if (expression === undefined) {
      return missing('tagValues', '未采集完整的 LF-Tag 表达式正文。', source.expression, [owner?.id])
    }
    if (!isTagExpression(expression)) return finding('tagValues', 'deny', 'LF-Tag 表达式需要非空的键和值字符串列表。',
      source.expression, [owner.id], 'R9', 'invalidInput')
    const checks = []
    for (const [key, values] of Object.entries(expression)) {
      const candidates = [...index.values()].filter(item => item.type === 'lfTag' && item.account === owner.account &&
        item.region === owner.region && String(item.key ?? item.name).toLowerCase() === key.toLowerCase())
      for (const value of values) {
        const matches = candidates.filter(tag => {
          const vocabulary = tag.values ?? tag.tagValues
          return !vocabulary || vocabulary.some(item => typeof item === 'string' && item.toLowerCase() === value.toLowerCase())
        })
        const scopeId = 'tag:' + key + ':' + value
        if (!matches.length) {
          checks.push(finding(scopeId, complete(snapshot, 'resources', owner) ? 'deny' : 'unknown',
            '未找到此表达式正文键值的 LF-Tag。', source.expression, candidates.map(tag => tag.id), 'R9'))
          continue
        }
        checks.push(either(matches.map(tag => {
          const entry = api.entry(tag.id, principalId)
          const paths = entry?.paths?.filter(path => path.action === action)
          const scoped = paths?.some(path => Array.isArray(path.grant?.tagValues))
          const available = paths?.filter(path => !path.grant?.tagValues || path.grant.tagValues.some(candidate =>
            candidate === '*' || typeof candidate === 'string' && candidate.toLowerCase() === value.toLowerCase()))
          const fallback = entry?.missing ?? missing(scopeId, '未采集此键值的 LF 权限。', source.expression, [tag.id])
          const grant = scoped ? either([...(available ?? []).map(path => path.decision), fallback], fallback) : permission(tag, action)
          const resolved = own(operation.evidence, scopeId)
          if (resolved === undefined) return grant
          return together(grant, gate(scopeId, '检查键值级标签授权范围。', source.expression, undefined, [tag.id]))
        }), unresolved(scopeId)))
      }
    }
    return together(...checks)
  }

  const resolvedManagementObject = (collection, type) => {
    const record = snapshot[collection]?.find(candidate => candidate.id === id)
    return record ? { ...record, ...target, type } : target
  }
  const expressionManagement = () => {
    const expression = resolvedManagementObject('expressions', 'lfTagExpression')
    const specifiedCatalog = object(operation.catalogId)
    const root = operation.catalogId && !specifiedCatalog ? undefined : rootCatalog(specifiedCatalog ?? expression)
    const creating = type === 'CreateLFTagExpression'
    const updating = type === 'UpdateLFTagExpression'
    if ((creating || updating) && root && (root.account !== principal.account ||
      [query.region, operation.region].some(value => value && value !== root.region) ||
      specifiedCatalog && !['catalog', 'catalogLink'].includes(specifiedCatalog.type) ||
      updating && expression && catalogOf(expression) && rootOf(expression)?.id !== root.id)) {
      add('rootCatalog', finding('expressionCatalogScope', 'deny', 'LF-Tag 表达式请求的根 Catalog、账号或区域不一致。',
        source.expression, [root.id, specifiedCatalog?.id, expression?.id], 'R9', 'inputConflict'))
      add('managementIam', lfIam(type))
      return
    }
    const action = { UpdateLFTagExpression: 'ALTER', DeleteLFTagExpression: 'DROP', GetLFTagExpression: 'DESCRIBE', ListLFTagExpressions: 'DESCRIBE' }[type]
    if (creating) {
      add('rootCatalog', together(permission(root, 'CREATE_LF_TAG_EXPRESSION'), finding('rootCatalog', root ? 'allow' : 'unknown',
        'CREATE_LF_TAG_EXPRESSION 必须在账号和区域的根 Catalog 获得。', source.expression, [root?.id], 'R9')))
    } else {
      add('expressionPermission', permission(expression, action))
    }
    if (creating || updating) add('tagValues', tagChecks(operation.expression ?? operation.proposedResource?.expression,
      'GRANT_WITH_LF_TAG_EXPRESSION', root))
    add('managementIam', lfIam(type))
  }

  const policyManagement = () => {
    const policy = resolvedManagementObject('rlsPolicies', 'rlsPolicy')
    const creating = type === 'CreateRLSPolicy'
    const updating = type === 'UpdateRLSPolicy'
    const attachments = ['AttachRLSPolicy', 'DetachRLSPolicy', 'ListRLSPolicyAttachments'].includes(type)
    const catalog = object(operation.catalogId) ?? catalogOf(policy) ?? rootCatalog(policy)
    const localAdmin = principal.admin === 'full' && catalog?.account === principal.account &&
      (policy ? !policy.account || policy.account === principal.account : creating || type === 'ListRLSPolicies')
    const adminPolicy = finding('policyAdmin', 'allow', '全权数据湖管理员可管理本账号的 RLS 策略和附件。', source.rls, [catalog?.id, policy?.id], 'R9')
    const action = attachments ? 'ASSOCIATE' : ({ UpdateRLSPolicy: 'ALTER', DeleteRLSPolicy: 'DROP' })[type] ?? 'DESCRIBE'
    add('policyPermission', localAdmin ? adminPolicy : creating ? permission(catalog, 'CREATE_RLS_POLICY') : permission(policy, action))
    add('managementIam', lfIam(type))
    if (attachments) {
      const table = object(operation.tableId ?? operation.selector?.resourceId)
      const adminAttachment = localAdmin && (table?.account === principal.account || operation.expression ||
        type === 'ListRLSPolicyAttachments' && !operation.tableId && !operation.selector)
      add('attachmentTarget', adminAttachment ? adminPolicy : table ? permission(table, 'ALL', principalId, true) :
        operation.expression ? tagChecks(operation.expression, 'MANAGE_TAG_POLICY', catalog) :
          unresolved('attachmentTarget', operation.tableId))
      if (type === 'AttachRLSPolicy' && table && policy) {
        const schema = validateAttachmentColumns(policy, table)
        add('attachmentSchema', finding('attachmentSchema', schema.status, schema.message ?? '策略声明的列与目标表 schema 匹配。',
          source.rlsAttachments, [policy.id, table.id], 'R9'))
      }
      return
    }
    if (!creating && !updating) return
    const references = operation.references ?? operation.referenceTableIds ?? operation.proposedResource?.referenceTableIds
    const predicate = operation.predicate ?? operation.proposedResource?.predicate ??
      (updating ? policy?.predicate ?? snapshot.rlsPolicies?.find(candidate => candidate.id === id)?.predicate : undefined)
    const referenceIds = Array.isArray(references) ? references.map(reference =>
      typeof reference === 'string' ? reference : reference?.tableId ?? reference?.id) : []
    const syntax = predicate && validatePredicate(predicate, {
      id: policy?.id,
      columns: operation.attachmentColumns ?? operation.proposedResource?.attachmentColumns ?? policy?.attachmentColumns ??
        snapshot.rlsPolicies?.find(candidate => candidate.id === id)?.attachmentColumns
    }, { mode: 'RLS' })
    const tablesUnconfirmed = () => add('referenceTables',
      missing('referenceTables', '无法确认策略最终正文的引用表与所提供的 ID 一一对应。', source.rlsReferences, [policy?.id, ...referenceIds]))
    if (references !== undefined && !Array.isArray(references) || !predicate && !referenceIds.length) return tablesUnconfirmed()
    if (syntax && syntax.status !== 'allow') add('policyPredicate', syntax)
    if (syntax?.hasSubquery && syntax.status === 'allow') {
      const resolved = syntax.referenceTables.map(parts => {
        const [account, databaseName, tableName] = parts.length === 2 ? [principal.account, ...parts] : parts
        if (account !== principal.account || !databaseName || !tableName) return undefined
        const matches = resources.filter(table => {
          const database = parent(table)
          if (!catalog || catalogOf(table)?.id !== catalog.id || !['database', 'databaseLink'].includes(database?.type) ||
            table.account !== principal.account || !tableTypes.has(table.type) || deleted(table)) return false
          return databaseName.toLowerCase() === database.name.toLowerCase() && tableName.toLowerCase() === table.name.toLowerCase()
        })
        return matches.length === 1 ? matches[0].id : undefined
      })
      const expected = new Set(resolved)
      const supplied = new Set(referenceIds)
      if (!syntax.referencesResolved || !resolved.length ||
        !referenceIds.length || expected.has(undefined) || expected.size !== supplied.size ||
        [...expected].some(tableId => !supplied.has(tableId))) return tablesUnconfirmed()
    }
    for (const referenceId of referenceIds) {
      const table = object(referenceId)
      if (!table) {
        add('referenceTables', unresolved('referenceTable', referenceId))
        continue
      }
      const refCatalog = catalogOf(table)
      const registered = registration(table).mode
      const suitable = table.type !== 'table' || deleted(table) || table.account !== principal.account ||
        catalog && refCatalog && catalog.id !== refCatalog.id || registered === 'unregistered' ? false :
        !catalog || !refCatalog || !['lf', 'hybrid'].includes(registered) ? undefined : true
      add('referenceTable:' + table.id, together(
        gate('referenceTable:' + table.id, 'RLS 引用表须为同一 Catalog 下已注册的基表。', source.rlsReferences, suitable, [policy?.id, table.id]),
        glueIam('GetTable', table),
        permission(table, 'SELECT', principalId, true)
      ))
    }
  }

  const governedUdf = () => {
    let item = target
    const inputDatabase = object(operation.databaseId)
    if (inputDatabase?.type === 'databaseLink') {
      const routed = follow(inputDatabase)
      add('udfLink', together(routeLink(inputDatabase, 'GetUserDefinedFunction', operation.executionPrincipalId ?? null), routed.decision))
      if (routed.target) {
        item = resources.find(candidate => candidate.type === 'udf' && candidate.parentId === routed.target.id &&
          candidate.name === (operation.name ?? target?.name))
      }
    }
    if (!item) return add('udf', unresolved('udf', id))
    details.targetId = item.id
    const actor = operation.executionPrincipalId ?? null
    const platform = operation.engine
    const crossAccount = identity(actor) ? identity(actor).account !== item.account : undefined
    const governed = item.governanceMode === undefined ? undefined : item.governanceMode.toUpperCase() === 'LAKE_FORMATION'
    add('udf', gate('udf', '调用需要 Lake Formation 治理的函数对象。', source.udf, governed, [item.id]))
    const rawVersion = String(operation.engineVersion ?? '').replace(/^emr-spark-/, '')
    const version = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(rawVersion)
    const [major, minor] = version ? version.slice(1).map(Number) : []
    let supported
    if (platform === 'emrEks') supported = false
    if (version && platform === 'emrServerless') supported = major === 7 && minor >= 14 || major === 8 && minor >= 2
    if (version && platform === 'emrEc2') supported = major === 8 && minor >= 2
    if (version && platform === 'glue') supported = major >= 6 && (major > 6 || minor >= 1)
    add('udfEngine', gate('udfEngine', '检查该平台版本及 Lake Formation 作业模式对 governed UDF 的支持。', source.udfEmr,
      supported === false || operation.mode && !['fgac', 'fta'].includes(operation.mode) ? false :
        supported === true && ['fgac', 'fta'].includes(operation.mode) ? true : undefined, [item.id]))
    add('udfDeclared', gate('udfDeclared', '检查作业声明与 SQL 使用的函数 ARN。', source.udfEmr, operation.udfDeclared, [item.id]))
    if (platform === 'emrEc2') add('udfApproved', gate('udfApproved', '检查 EMR EC2 集群配置批准的函数 ARN。', source.udfEmr,
      operation.udfApproved, [item.id]))
    const mechanism = operation.shareMechanism
    if (crossAccount) {
      const shared = mechanism === 'emr' && ['emrServerless', 'emrEc2'].includes(platform) ? true : undefined
      add('udfShare', mechanism?.toLowerCase() === 'ram' ?
        finding('udfShare', 'deny', 'Governed UDF 不支持经 RAM 跨账号共享。', source.udf, [item.id], 'R6') :
        gate('udfShare', '检查实际的 EMR 跨账号授权路径。', source.udfEmr, shared, [item.id]))
    }
    const execute = crossAccount && mechanism?.toLowerCase() !== 'ram' && own(operation.evidence, 'udfExecute') !== undefined ?
      gate('udfExecute', '检查消费运行角色在生产方函数上的已观测 EXECUTE。', source.udfEmr, undefined, [item.id, actor]) :
      permission(item, 'EXECUTE', actor)
    add('udfExecute', execute)
    add('udfMetadata', glueIam('GetUserDefinedFunction', item, actor, { metadata: true }))
    add('udfArtifact', gate('udfArtifact', '检查该作业是否可以装载治理函数代码和相关凭证。', source.udfEmr, operation.udfArtifact, [item.id]))
    const udfType = operation.udfUse ?? 'query'
    if (['policy', 'view'].includes(udfType)) {
      const udfPrincipal = operation.udfPrincipalId ?? item.udfPrincipalId ?? snapshot.principals?.find(candidate =>
        candidate.type === 'udf' && candidate.arn === api.arn?.(item))?.id
      if (!Array.isArray(operation.tableIds)) {
        add('udfTables', unresolved('udfTables', item.id))
      } else {
        for (const tableId of operation.tableIds) {
          const base = object(tableId)
          add('udfTable:' + tableId, base && udfPrincipal ? permission(base, 'SELECT', udfPrincipal) : unresolved('udfTable', tableId))
        }
      }
    }
  }

  const catalogEntry = () => {
    if (!target) return add('catalogEntry', unresolved('catalogEntry', id))
    details.targetId = target.id
    add('catalogEntry', metadata(target, 'GetCatalog'))
    if (target.type === 'catalogLink') {
      const linked = follow(target)
      add('federatedCatalog', together(linked.decision, linked.target ? metadata(linked.target, 'GetCatalog') : skip))
    }
  }

  const grantPermissions = () => {
    const result = api.grant(operation)
    const grant = operation.grant ?? operation.proposedGrant ?? operation
    const selector = grant.selector ?? { resourceId: grant.targetId }
    const expression = selector.expressionId && snapshot.expressions?.find(item => item.id === selector.expressionId)
    const resourceId = selector.resourceId ?? selector.databaseId ?? selector.catalogId ?? expression?.catalogId
    const resource = object(resourceId) ?? api.entry(resourceId, principalId)?.resource
    const recipientId = grant.recipientId ?? grant.principalId ?? operation.recipientId
    const recipient = identity(recipientId) ?? snapshot.principals?.find(item => recipientId && item.arn === recipientId) ??
      (/^\d{12}$/.test(recipientId) ? { id: recipientId, account: recipientId, type: 'account' } : undefined)
    add('grant', result)
    add('grantIam', lfIam('GrantPermissions'))
    const producer = resource?.account ?? grant.producerAccount ?? operation.producerAccount
    const external = recipient?.account && producer && (recipient.account !== producer || ['organization', 'ou'].includes(recipient.type))
    const downstream = principal.account !== producer && recipient?.account === principal.account
    const mechanism = String(grant.mechanism ?? grant.shareMechanism ?? '').toLowerCase()
    if (external && !downstream && resource?.type !== 'location' && (resource?.type !== 'udf' || mechanism === 'ram')) {
      add('grantRam', gate('grantRam', '检查共享方式适用的 RAM、Glue 权限与资源策略。', source.grant,
        operation.ramReady, [resource?.id, recipient.id]))
    }
  }

  const glueOperations = /^(Get|Create|Update|Delete|BatchGet|BatchCreate|BatchDelete)(Database|Table|TableVersion|Partition|UserDefinedFunction)s?$/
  if (type === 'GetDatabases' || type === 'SearchTables') scopeList()
  else if (type === 'AthenaSelect' || type === 'GlueSparkSelect' || type === 'SpectrumSelect' || type === 'EngineSelect') evaluateQuery()
  else if (type === 'S3GetObject' || type === 'S3PutObject') add('callerStorage', readWithCaller())
  else if (type === 'GetTemporaryDataLocationCredentials') {
    const result = fileVending()
    details.targetId = result.targetId
    details.credential = result.credential
    for (const step of result.steps) add(step.id, step)
  } else if (type === 'EmrS3GetObject') emrFiles()
  else if (type === 'CatalogEntry') catalogEntry()
  else if (type === 'GrantPermissions') grantPermissions()
  else if (type === 'ExecuteUDF' || type === 'EmrExecuteUdf') governedUdf()
  else if (['CreateLFTagExpression', 'UpdateLFTagExpression', 'DeleteLFTagExpression', 'GetLFTagExpression', 'ListLFTagExpressions'].includes(type)) expressionManagement()
  else if (['CreateRLSPolicy', 'UpdateRLSPolicy', 'DeleteRLSPolicy', 'GetRLSPolicy', 'ListRLSPolicies', 'AttachRLSPolicy', 'DetachRLSPolicy',
    'ListRLSPolicyAttachments'].includes(type)) policyManagement()
  else if (glueOperations.test(type)) {
    const chosen = operation.targetIds?.length ? operation.targetIds.map(object) : [target]
    const results = chosen.map(item => {
      const database = operation.databaseId ? object(operation.databaseId) : ['database', 'databaseLink'].includes(item?.type) ? item : parent(item)
      return routeGlue(item, database)
    })
    const result = results[0]
    details.targetId = result.target?.id
    if (result.items) details.items = result.items
    if (result.unresolvedItems) details.unresolvedItems = result.unresolvedItems
    if (chosen.length > 1) details.items = chosen.map((item, index) => listItem(item ?? { id: operation.targetIds[index] }, results[index]))
    if (result.decision.status === 'allow' && result.target && (type.startsWith('Get') || type.startsWith('BatchGet'))) {
      details.metadata = meta(result.target, principalId)
    }
    add('glue', together(...results.map(item => item.decision)))
  } else add('operation', gate('operation', '未内置该操作，请提供该请求的已解析条件。', source.lakeStorage))

  return { ...together(...steps), steps, ...details }
}
