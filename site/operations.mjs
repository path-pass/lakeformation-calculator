import { msg } from './diagnostics.mjs'
import { isOrdinaryAthenaView, validateAttachmentColumns, validatePredicate } from './rows.mjs'
import { catalogIdFor, coversS3Path, deletedGlueObject, locationPath, locationsCovering, registrationFor, registrationLocations, s3Path, linkTarget } from './resource-facts.mjs'
import { isTagExpression, savedExpressionRecords } from './lf-tag-input.mjs'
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
  expressionAdmin: lf + 'dg/managing-tag-expressions.html',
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

function finding(id, status, diagnostic, url, records = [], rule = 'R8', kind) {
  const ids = recordIds(records)
  return {
    status,
    evidence: [{ id: evidenceId(id, ids, rule, status, diagnostic.code, diagnostic.params, url, kind), rule, ...diagnostic, records: ids, sources: url ? [{ url }] : [],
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
  const locations = registrationLocations(snapshot)
  const registration = item => registrationFor(snapshot, item ?? {}, index, locations)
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
  const catalogOf = item => object(catalogIdFor(item, index))
  const rootOf = item => ancestry(item).filter(ancestor => ancestor.type === 'catalog').at(-1)
  const datashare = item => ancestry(item).some(ancestor => ancestor.federation === 'redshiftDatashare')
  const workgroupRegion = operation.type === 'AthenaSelect' && typeof operation.workgroupArn === 'string' ?
    /^arn:[^:]+:athena:([^:]+):[^:]+:workgroup\/.+/.exec(operation.workgroupArn)?.[1] : undefined
  const region = [query.region, operation.region, operation.rawTarget?.region, workgroupRegion]
    .find(value => typeof value === 'string' && value.length)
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
  const missing = (stepId, diagnostic, url, records) => finding(stepId, 'unknown', diagnostic, url, records)
  const unresolved = (stepId, recordId) => missing(stepId, msg('operation.requestObjectMissing'), source.routes, [recordId])
  const gate = (stepId, diagnostic, url, value, records = []) => {
    const supplied = own(operation.evidence, stepId)
    const observed = typeof supplied === 'string' ? supplied : supplied?.status
    const fact = yesNo(value)
    if (fact !== 'unknown' && ['allow', 'deny'].includes(observed) && observed !== fact) {
      return finding(stepId, 'unknown', msg('operation.requestEvidenceConflict'), url, [...records, supplied?.id], 'R8', 'inputConflict')
    }
    const accepted = statuses.has(observed) || stepId === 's3AccessGrants' && observed === 'notApplicable'
    return finding(stepId, fact !== 'unknown' ? fact : accepted ? observed : 'unknown', diagnostic, url, [...records, supplied?.id])
  }
  const iam = (action, resource, actor = principalId, scope, account, context) => {
    const arn = typeof resource === 'string' ? resource : resource && (api.arn?.(resource) ?? resource.arn)
    if (!actor || !arn || arn.length > MAX_MATCH_LENGTH) {
      return missing('iam:' + (scope ?? action), msg('operation.iamIdentityOrResourceMissing'), source.glueIam, [actor, resource?.id])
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
    if (gone) return finding('metadata:' + item.id, 'deny', msg('operation.metadataRemoved'), source.routes, [item.id, gone.id], 'R6')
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
    if (kind === 'none') return finding(stepId, 'notApplicable', msg('operation.metadataUnencrypted'), source.encryption, [item.id], 'R6')
    if (kind === 'awsGlue' || kind === 'awsManaged') {
      return finding(stepId, crossAccount ? 'deny' : 'allow', msg('operation.metadataServiceKey'), source.shareEncryption, [item.id], 'R6')
    }
    if (kind !== 'customer') return gate(stepId, msg('operation.metadataKeyMissing'), source.encryption, undefined, [item.id])
    if (key.mode === 'direct') return iam('kms:Decrypt', key.keyArn, actor, stepId, key.keyAccount)
    if (key.mode !== 'delegated') return missing(stepId, msg('operation.metadataDecryptionModeMissing'), source.encryption, [item.id])
    return together(
      crossAccount ? gate('metadataDelegationCrossAccount:' + item.id, msg('operation.metadataDelegationCrossAccount'), source.encryption, key.crossAccount, [item.id]) : skip,
      gate('metadataDelegationTrust:' + item.id, msg('operation.metadataDelegationTrust'), source.encryption, key.trust, [item.id, key.roleId]),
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
      checks.push(missing(action + ':ancestor', msg('operation.glueAncestorsMissing'), source.glueIam,
        [item.id, missingParent?.parentId, incompleteCatalog?.catalogId]))
    }
    if (options.descendants && !complete(snapshot, 'resources', item)) {
      checks.push(gate('deleteDescendants:' + item.id, msg('operation.glueDeleteDescendantsUnconfirmed'), source.glueIam, undefined, [item.id]))
    }
    if (options.metadata) checks.push(...chain.map(candidate => encryption(candidate, actor)))
    return together(...checks)
  }
  const metadata = (item, action, actor = principalId) =>
    together(meta(item, actor), glueIam(action, item, actor, { metadata: true }))

  const routeLink = (link, action, actor = principalId) => {
    if (identity(actor)?.type === 'saml') return finding('samlLink:' + link.id, 'deny', msg('operation.samlLinkUnsupported'), source.region, [link.id], 'R6')
    return metadata(link, action, actor)
  }
  const follow = link => {
    const result = object(link.targetId)
    const gone = deleted(result)
    const missingTarget = !result || gone
    const linked = linkTypes.has(result?.type)
    return {
      target: linkTarget(snapshot, link, index),
      decision: linked ? finding('linkTarget:' + link.id, 'deny', msg('operation.linkHopLimit'), source.routes, [link.id, result.id], 'R6') :
        missingTarget ? finding('linkTarget:' + link.id, link.targetStatus === 'missing' || gone ? 'deny' : 'unknown',
          msg('operation.linkTargetMissing'), source.routes, [link.id, link.targetId, gone?.id], 'R6') :
          finding('linkTarget:' + link.id, 'allow', msg('operation.linkTargetResolved'), source.routes, [link.id, result.id], 'R6')
    }
  }
  const inContainer = (link, destination) => {
    const container = ancestry(link).find(item => item.type === 'catalogLink')
    if (!container) return skip
    const targetCatalog = catalogOf(destination)
    const status = container.targetId && targetCatalog ? (container.targetId === targetCatalog.id ? 'allow' : 'deny') : 'unknown'
    return finding('containerTarget:' + link.id, status, msg('operation.containerCatalogMismatch'), source.routes, [link.id, container.id, targetCatalog?.id], 'R6')
  }
  const getAcrossLink = (link, action, actor = principalId, fallback = false) => {
    const local = routeLink(link, action, actor)
    const routed = follow(link)
    const destination = together(routed.decision,
      routed.target ? together(inContainer(link, routed.target), metadata(routed.target, action, actor)) : skip)
    if (fallback && destination.status === 'deny' && local.status === 'allow') {
      return { target: link, decision: { status: 'allow', evidence: [...local.evidence, ...destination.evidence,
        ...finding('linkFallback:' + link.id, 'allow', msg('operation.databaseLinkFallback'), source.routes, [link.id], 'R6').evidence] } }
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
    if (!path) return missing('position', msg('operation.invalidStorageLocation'), source.position, [item?.id])
    const scope = requestLocation(path, item ?? database)
    const { location, mode, conflict, evidence } = registration(scope)
    if (conflict) return { status: 'unknown', evidence }
    if (mode === 'unregistered') return { status: 'allow', evidence }
    if (mode === 'unknown') return together({ status: 'notApplicable', evidence },
      gate('position', msg('operation.locationRegistrationUnknown'), source.position, undefined, [location?.id]))
    const parentLocation = type === 'CreateTable' ? database : type.includes('Partition') ? item : undefined
    if (coversS3Path(locationPath(parentLocation), path) && ['lf', 'hybrid'].includes(registration(parentLocation).mode)) {
      return finding('position', 'allow', msg('operation.underRegisteredParent'), source.position, [location?.id, database?.id, item?.id])
    }
    return either(locationsCovering(snapshot, path, scope, locations)
      .filter(candidate => ['lf', 'hybrid'].includes(registration(candidate).mode))
      .map(candidate => api.permission(candidate.id, 'DATA_LOCATION_ACCESS', { principalId })),
    missing('position', msg('operation.locationAccessUnconfirmed'), source.position, [location?.id]))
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
      const supplied = gate('listScope', msg('operation.searchShareTypeConflict'), apiUrl)
      supplied.evidence[0].kind = 'documentConflict'
      supplied.evidence[0].sources = [
        { url: apiUrl, quote: 'The allowable values are `FOREIGN` or `ALL`.' },
        { url: apiUrl, quote: 'Valid Values: `FOREIGN | ALL | FEDERATED`' }
      ]
      return add('listScope', supplied)
    }
    if (!['LOCAL', 'FOREIGN', 'FEDERATED', 'ALL'].includes(shareType)) {
      return add('listScope', finding('listScope', 'deny', msg('operation.unsupportedResourceShareType'), apiUrl))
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
    add('listScope', finding('listScope', 'allow', msg('operation.listShareScope'), apiUrl, [root?.id], 'R6'))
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
    const wrongGetTableType = (...items) => finding('getTableType', 'deny', msg('operation.glueGetTableTypeMismatch'),
      glue + 'webapi/API_GetTable.html', items.map(candidate => candidate?.id), 'R6', 'inputConflict')
    if (type === 'GetTable' && item && !tableTypes.has(item.type) &&
      !(item.type === 'databaseLink' && item.id === database?.id)) {
      return { decision: wrongGetTableType(item) }
    }
    if (principal.type === 'saml' && (linkTypes.has(item?.type) || linkTypes.has(database?.type) || linkTypes.has(operation.proposedResource?.type))) {
      return { decision: finding('samlLink', 'deny', msg('operation.samlLinkUnsupported'), source.region, [item?.id, database?.id], 'R6') }
    }
    if (operation.databaseId && !inputDatabase && tableOperation) return { decision: unresolved('database', operation.databaseId) }
    if (tableOperation && operation.databaseId &&
      (!['database', 'databaseLink'].includes(database?.type) ||
        database.type === 'database' && item && item.id !== database.id && item.parentId !== database.id)) {
      return { decision: finding('databaseMismatch', 'deny', msg('operation.glueDatabaseMismatch'), source.routes,
        [database?.id, item?.id], 'R6', 'inputConflict') }
    }
    if (operation.catalogId) {
      const requestedCatalog = object(operation.catalogId)
      const localEntry = tableOperation ? database ?? item : item
      const localCatalogId = catalogIdFor(localEntry, index, { includeLinks: true })
      const tableCatalogId = database?.type === 'database' && item?.parentId === database.id
        ? catalogIdFor(item, index, { includeLinks: true }) : undefined
      const actualCatalog = object(localCatalogId ?? tableCatalogId)
      if (!requestedCatalog || localEntry && !actualCatalog) return { decision: unresolved('catalog', operation.catalogId) }
      if (!['catalog', 'catalogLink'].includes(requestedCatalog.type) || actualCatalog && requestedCatalog.id !== actualCatalog.id) {
        return { decision: finding('catalogMismatch', 'deny', msg('operation.glueCatalogMismatch'), source.routes,
          [requestedCatalog.id, actualCatalog?.id, localEntry?.id], 'R6', 'inputConflict') }
      }
    }
    if (tableOperation && database?.type === 'databaseLink') {
      if (creatingTableLink || (!deleting && !reading && item?.type === 'tableLink')) {
        return { decision: finding('doubleLink', 'deny', msg('operation.glueLinkCombinationUnsupported'), source.routes, [database.id, item?.id], 'R6') }
      }
      const link = database
      const routed = follow(link)
      checks.push(routeLink(link, type), routed.decision)
      if (!routed.target) return { decision: together(...checks) }
      if (type === 'GetTable' && routed.target.type !== 'database') {
        return { decision: together(...checks, wrongGetTableType(link, routed.target)) }
      }
      database = routed.target
      viaDatabaseLink = true
      if (!item || item.id === link.id || item.parentId === link.id) {
        const name = operation.name ?? item?.name
        item = resources.find(candidate => candidate.parentId === database.id && candidate.name === name && !deleted(candidate))
      } else if (item.id !== database.id && item.parentId !== database.id) {
        return { decision: together(...checks,
          finding('linkDatabaseMismatch', 'deny', msg('operation.linkedDatabaseMismatch'), source.routes, [link.id, item.id], 'R6')) }
      }
      if (item?.type === 'tableLink' && partition && reading) return { decision: together(...checks), items: [] }
      if (item?.type === 'tableLink' && !reading && !deleting) {
        return { decision: together(...checks,
          finding('doubleLink', 'deny', msg('operation.glueDoubleLinkUnsupported'), source.routes, [link.id, item.id], 'R6')) }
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
      if (gone) return { decision: together(...checks, finding('deletedContainer', 'deny', msg('operation.glueCreateTargetDeleted'),
        source.routes, [container.id, gone.id], 'R6')) }
      if (type === 'CreateTable' && datashare(container)) checks.push(finding('datashareCreateTable', 'deny',
        msg('operation.datashareCreateTableUnsupported'), source.redshift, [container.id], 'R6'))
      const requested = operation.proposedResource
      if (requested && creatingTableLink) checks.push(inContainer({ ...requested, parentId: container.id }, object(requested.targetId)))
      const newItem = requested && { ...requested, id: requested.id ?? 'proposed', parentId: container.id,
        catalogId: catalogOf(container)?.id, account: container.account, region: container.region }
      const action = { CreateDatabase: 'CREATE_DATABASE', CreateTable: 'CREATE_TABLE', CreateUserDefinedFunction: 'CREATE_TABLE' }[type]
      const containerPath = api.entry(container.id, principalId)?.hybrid?.metadata
      const authorization = containerPath === 'iam' ? skip :
        containerPath === 'unknown' ? missing('createPath', msg('operation.glueCreatePathUnknown'), source.metadata, [container.id]) :
        permission(container, action)
      return {
        target: newItem ?? container,
        decision: together(...checks, authorization, glueIam(type, newItem ?? container), position(newItem, container))
      }
    }

    if (!item) return { decision: together(...checks, unresolved(type, id)) }
    if (type === 'GetTable') {
      const linkTarget = item.type === 'tableLink' ? object(item.targetId) : undefined
      if (!tableTypes.has(item.type) || linkTarget && !['table', 'view'].includes(linkTarget.type)) {
        return { decision: together(...checks, wrongGetTableType(initial, item, linkTarget)) }
      }
    }
    const gone = deleted(item)
    if (gone) return { decision: together(...checks, finding('deletedTarget', 'deny', msg('operation.objectDeleted'), source.routes, [item.id, gone.id], 'R6')) }
    if (reading) return { target: item, decision: together(...checks, metadata(item, type)) }
    const drop = deleting && !partition
    const action = drop ? 'DROP' : 'ALTER'
    const hybrid = api.entry(item.id, principalId)?.hybrid?.metadata
    const authorization = hybrid === 'iam' ? skip :
      hybrid === 'unknown' ? missing('mutationPath', msg('operation.glueMutationPathUnknown'), source.metadata, [item.id]) :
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
        gate(scope + ':kms', msg('operation.s3KeyUnknown'), source.lakeRole)
  )
  const readWithCaller = (actor = principalId) => {
    const path = s3Path(operation.path, { exact: true })
    if (operation.path !== undefined && !path) return missing('callerStorage', msg('operation.invalidS3ObjectPath'), source.lakeStorage)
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
    const eligible = (candidate, throughDatabase = databaseLinks) => {
      if (!candidate || deleted(candidate) || candidate.account !== caller.account || region && candidate.region !== region) return false
      if (candidate.type === 'tableLink') return candidate.targetId === item.id && (!sameName || candidate.name === item.name)
      const database = parent(item)
      return throughDatabase && candidate.type === 'databaseLink' && database?.type === 'database' &&
        candidate.targetId === database.id && !deleted(database) && (!sameName || candidate.name === database.name)
    }
    const candidates = explicit ? [link] : resources
    const route = candidate => together(routeLink(candidate, 'GetTable', actor), inContainer(candidate, item))
    const routes = candidates.filter(candidate => eligible(candidate)).map(route)
    if (sameName && type === 'AthenaSelect' && item.account !== caller.account && routes.every(result => result.status === 'deny')) {
      const databaseRoute = candidates.filter(candidate => eligible(candidate, true)).map(route).find(result => result.status !== 'deny')
      if (databaseRoute) return together(databaseRoute, missing('engineLink:' + item.id,
        msg('operation.viewDatabaseLinkUnconfirmed'), source.athenaSharing, [item.id]))
    }
    if (!routes.length) {
      const resolved = explicit && !!link || complete(snapshot, 'resources', caller)
      return finding('engineLink:' + item.id, resolved ? 'deny' : 'unknown',
        sameName ? msg('operation.engineSameNameLinkRequired') : msg('operation.engineReadableLinkRequired'),
        sameName ? (type === 'GlueSparkSelect' ? source.glueSpark : source.athenaSharing) : source.routes, [item.id, link?.id], 'R6')
    }
    return either(routes, unresolved('engineLink', item.id))
  }

  const selection = (item, actor, requested, conditions = [], ignoreDcf = false) => {
    const entry = api.entry(item.id, actor)
    if (!entry) return unresolved('source', item.id)
    if (entry.hybrid?.metadata === 'unknown') return missing('source:' + item.id,
      msg('operation.tableMetadataAuthPathUnknown'), source.metadata, [item.id])
    if (entry.hybrid?.metadata === 'iam') {
      const names = columnsOf(item)
      if (!names && (conditions.length || requested?.length)) return missing('columns:' + item.id, msg('operation.sourceSchemaMissing'), source.metadata, [item.id])
      const missingColumns = [...(requested ?? []), ...conditions].filter(column => column !== '*' && !names?.includes(column))
      return finding('source:' + item.id, missingColumns.length ? 'deny' : 'allow',
        missingColumns.length ? msg('operation.sourceColumnMissing') : msg('operation.sourceMetadataUsesIam'),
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
      msg('operation.visibleSchemaRequired'), source.athenaLimits, [item.id]))
    if (needsStar) names.push(...visible)
    return together(select, ...[...new Set(names)].map(name => own(rows?.columns, name) ??
      finding('column:' + item.id + ':' + name, columnsOf(item) ? 'deny' : 'unknown',
        msg('operation.columnSelectUnconfirmed', { column: name }), source.metadata, [item.id], 'R4')))
  }
  const shareEvidence = (item, actor) => {
    const share = api.entry(item.id, actor)?.share
    const decision = finding('viewShare:' + item.id, share?.status ?? 'unknown',
      msg('operation.viewBaseShareRequired'), source.athenaSharing, [item.id], 'R6')
    return { ...decision, evidence: [...decision.evidence, ...(share?.evidence ?? [])] }
  }

  const viewSources = (view, actor) => {
    const ordinary = isOrdinaryAthenaView(view)
    const securityDefiner = ['securityDefiner', 'definer'].includes(view.viewType)
    if (!ordinary && !securityDefiner) return { decision: gate('viewType', msg('operation.viewTypeUnconfirmed'), source.view, undefined, [view.id]), bases: [] }
    const checks = []
    const bases = []
    const baseActor = securityDefiner ? view.definerId : actor
    if (securityDefiner) checks.push(
      gate('viewDefinerTrust', msg('operation.viewDefinerTrust'), source.view, view.definerTrust, [view.id, baseActor]),
      gate('viewEngine', msg('operation.viewEngineCompatibility'), source.view, view.engineSupported, [view.id])
    )
    if (!identity(baseActor) || !Array.isArray(view.baseTables) || !view.baseTables.length) {
      return { decision: together(...checks, gate('viewPlan', msg('operation.viewBasePlanMissing'), source.view, undefined, [view.id, baseActor])), bases }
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
          gate('viewColumns:' + base.id, msg('operation.viewBaseColumnsMissing'), source.view, undefined, [view.id, base.id]))
    }
    return { decision: together(...checks), bases }
  }

  const dataAvailability = item => {
    const gone = deleted(item)
    if (gone) return finding('sourceLifecycle:' + item.id, 'deny', msg('operation.glueObjectDeleted'), source.routes, [item.id, gone.id], 'R6')
    if (!datashare(item)) return skip
    const chain = ancestry(item).filter(candidate => ['table', 'database'].includes(candidate.type))
    const vanished = chain.find(candidate => ['deleted', 'missing'].includes(candidate.sourceStatus) || candidate.sourceExists === false)
    if (vanished) return finding('sourceLifecycle:' + item.id, 'deny', msg('operation.redshiftSourceMissing'), source.redshift, [item.id, vanished.id], 'R6')
    const observed = chain.every(candidate => ['active', 'available', 'recreated'].includes(candidate.sourceStatus) || candidate.sourceExists === true)
    return gate('sourceLifecycle:' + item.id, msg('operation.redshiftSourceLifecycle'), source.redshift, observed ? true : undefined, [item.id])
  }

  const sourceStorage = (item, actor, iamActor, ignoreDcf = false) => {
    const entry = api.entry(item.id, actor)
    const registrationInfo = registration(item)
    const { mode, location, conflict, evidence } = registrationInfo
    const sourcePath = s3Path(operation.sourcePath, { exact: true })
    if (operation.sourcePath !== undefined && !sourcePath) return {
      storage: missing('sourceStorage:' + item.id, msg('operation.invalidSourcePath'), source.lakeStorage, [item.id])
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
          msg('operation.directS3FiltersUnconfirmed'), source.lakeStorage, [item.id]).evidence)
      }
      return { storage: direct }
    }
    const getDataAccess = iam('lakeformation:GetDataAccess', '*', iamActor, 'getDataAccess')
    if (storagePath !== 'lf') return {
      storage: together({ ...skip, evidence },
        gate('sourceStorage:' + item.id, msg('operation.sourceStoragePathUnknown'), source.lakeStorage, undefined, [item.id]))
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
      gate('fineGrainedEngine:' + item.id, msg('operation.athenaFilterVersion'),
        source.athenaLimits, operation.engineVersion === 3 || operation.engineVersion === '3' ? true : undefined, [item.id])
    ) : type === 'AthenaSelect' && (rls?.status === 'unknown' ||
      !ignoreDcf && !plainFullTable && clauses.some(clause => clause.status === 'unknown' && clause.predicates?.length)) ?
      gate('queryPlanning:' + item.id, msg('operation.queryPlanningUnconfirmed'), source.athenaLimits, undefined, [item.id]) : skip
    const registrationActor = location?.registrationRoleId ?? location?.roleId ?? item.registrationRoleId
    return {
      getDataAccess, planning,
      storage: together(
        registeredRead(item, location, registrationActor ?? null, 'registrationStorage', path),
        gate('registrationRoleTrust:' + item.id, msg('operation.registrationRoleTrust'), source.lakeRole,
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
    // The identity whose Lake Formation permissions decide the source table, for callers that show its data.
    details.sourcePrincipal = actor ? { id: actor } : {
      id: null,
      reason: msg('operation.sourcePrincipalUnresolved', { field: isAthena ? 'propagationPrincipalId' : 'executionPrincipalId' })
    }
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
    const crossRegion = isAthena && region && item?.region && region !== item.region
    const directExternalCatalog = isAthena && operation.externalCatalogArn && !ordinaryView
    if (actor && item && explicitLink && !link) {
      add('engineLink', unresolved('engineLink', operation.linkId))
    } else if (actor && item && (link || crossRegion || foreign && (isAthena && !directExternalCatalog || isGlue && needsSameName))) {
      add('engineLink', engineLink(item, actor, link, {
        sameName: needsSameName, explicit: explicitLink, databaseLinks: isAthena && item.type === 'table'
      }))
    }
    const referenced = item?.type === 'view' && actor ? viewSources(item, actor) : { decision: skip, bases: [] }
    if (item && actor) {
      // Whose rules decide the source table for this request: Lake Formation grants, or IAM for a hybrid table
      // that is not opted in. Callers show Lake Formation's visible data only for the first.
      const hybrid = api.entry(item.id, actor)?.hybrid?.metadata
      details.sourceAccess = hybrid === 'iam' ? 'iam' : hybrid === 'unknown' || !api.entry(item.id, actor) ? 'unknown' : 'lakeFormation'
      const data = together(dataAvailability(item), selection(item, actor, operation.columns, operation.conditionColumns), referenced.decision)
      add('source', data)
      details.source = data
      add('sourceMetadata', metadata(item, 'GetTable', actor))
      if (ordinaryView) {
        const rowActor = referenced.bases[0]?.actor ?? actor
        const baseRowsUncertain = referenced.bases.some(base => api.rows(base.item.id, rowActor)?.rls?.status !== 'absent')
        const proof = gate('viewRange', msg('operation.viewRangeDefinition'), source.athenaLimits,
          (item.viewRangeKnown === true || item.viewPredicate) && !baseRowsUncertain ? true : undefined, [item.id])
        const rows = proof.status === 'allow' ? api.rows(item.id, actor) : undefined
        details.viewRange = { ...proof, ...(rows ? { columns: rows.columns, samples: rows.samples } : {}) }
      }
    } else {
      add('source', unresolved('source', item?.id ?? id))
    }
    if (item && type === 'SpectrumSelect' && region && item.region !== region) {
      add('engineRegion', finding('engineRegion', 'deny', msg('operation.spectrumCrossRegionUnsupported'), source.region, [link?.id, item.id], 'R6'))
    }
    if (isAthena && item && datashare(item)) {
      add('engine', finding('athenaDatashare', 'deny', msg('operation.athenaDatashareUnsupported'), source.redshift, [item.id], 'R6'))
    } else if (!isAthena) {
      add('engine', gate('engine', msg('operation.enginePrerequisites'), isGlue ? source.glueSpark : source.lakeStorage))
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
    const requestRegion = region ?? link?.region ?? (item.account === principal.account ? item.region : undefined)
    const localEntry = link ?? (item.account === principal.account && (!requestRegion || requestRegion === item.region) ? item : undefined)
    const requestCatalog = catalogOf(localEntry) ?? rootCatalog({ account: principal.account, region: requestRegion })
    const specifiedCatalog = object(operation.defaultCatalogId)
    if (operation.defaultCatalogId !== undefined && !specifiedCatalog) {
      return unresolved('defaultDatabaseCatalog', operation.defaultCatalogId)
    }
    if (specifiedCatalog && requestCatalog && specifiedCatalog.id !== requestCatalog.id) {
      return finding('defaultDatabaseScope', 'deny', msg('operation.athenaDefaultCatalogMismatch'),
        source.athenaLimits, [requestCatalog.id, specifiedCatalog.id], 'R8', 'inputConflict')
    }
    const expectedCatalog = requestCatalog ?? specifiedCatalog
    if (expectedCatalog && (expectedCatalog.type !== 'catalog' || expectedCatalog.account !== principal.account ||
      requestRegion && expectedCatalog.region !== requestRegion)) {
      return finding('defaultDatabaseScope', 'deny', msg('operation.athenaDefaultCatalogScope'),
        source.athenaLimits, [expectedCatalog.id], 'R8', 'inputConflict')
    }
    const inScope = candidate => candidate?.type === 'database' && candidate.name === 'default' &&
      candidate.account === principal.account && (!requestRegion || candidate.region === requestRegion) &&
      (!expectedCatalog || catalogOf(candidate)?.id === expectedCatalog.id)
    const selected = object(operation.defaultDatabaseId)
    if (selected && !inScope(selected)) {
      return finding('defaultDatabaseScope', 'deny', msg('operation.athenaDefaultDatabaseScope'),
        source.athenaLimits, [selected.id, expectedCatalog?.id], 'R8', 'inputConflict')
    }
    if (!expectedCatalog || !actor) return unresolved('defaultDatabase', operation.defaultDatabaseId)
    const candidates = operation.defaultDatabaseId ? (selected ? [selected] : []) : resources.filter(inScope)
    if (candidates.length !== 1) return unresolved('defaultDatabase', operation.defaultDatabaseId)
    const actual = candidates[0]
    return together(permission(actual, 'DESCRIBE', actor), metadata(actual, 'GetDatabase', actor))
  }

  const evaluateAthenaRequest = (mode, actor, item, checks, link) => {
    if (region && workgroupRegion && region !== workgroupRegion) {
      add('workgroupRegion', finding('workgroupRegion', 'deny',
        msg('operation.athenaWorkgroupRegionMismatch', { region, workgroupRegion }), source.athenaIam, [], 'R8', 'inputConflict'))
    }
    if (['iam', 'iamPropagation'].includes(mode)) {
      add('startQuery', iam('athena:StartQueryExecution', operation.workgroupArn, principalId, 'startQuery', operation.workgroupAccount))
      if (mode === 'iamPropagation') add('identityPropagation', gate('identityPropagation', msg('operation.iamWorkgroupIdentityPropagation'),
        source.identityCenter, actor ? true : undefined, [actor]))
    } else if (mode === 'identityCenter') {
      for (const [stepId, diagnostic] of Object.entries({
        applicationAssignment: msg('operation.identityCenterApplicationAssignment'),
        identityPropagation: msg('operation.identityCenterTrustedPropagation'),
        identityCenterIntegration: msg('operation.identityCenterLakeFormationIntegration'),
        identityCenterEntrypoint: msg('operation.identityCenterEntrypoint'),
        identityCenterServiceRole: msg('operation.identityCenterWorkgroupRole')
      })) add(stepId, gate(stepId, diagnostic, source.identityCenter))
    } else {
      add('workgroupMode', gate('workgroupMode', msg('operation.athenaWorkgroupModeUnknown'), source.identityCenter))
    }
    if (operation.externalCatalogArn) add('externalCatalog',
      iam('athena:GetDataCatalog', operation.externalCatalogArn, principalId, 'externalCatalog', operation.externalCatalogAccount))
    if (item && (checks.some(check => check.getDataAccess) || operation.defaultDatabaseId || operation.defaultDatabaseRequired === true)) {
      add('defaultDatabase', athenaDefaultDatabase(actor, item, link))
    }
    if (mode === 'identityCenter') {
      add('resultAccessGrants', gate('resultAccessGrants', msg('operation.identityCenterResultAccess'),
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
          missing('resultLocation', msg('operation.invalidResultPath'), source.athenaLimits) :
          resultRegistration.conflict ? { status: 'unknown', evidence: resultRegistration.evidence } :
          gate('resultLocation', msg('operation.athenaResultLocationRegistration'), source.athenaLimits,
            resultRegistration.mode === 'unknown' ? undefined : resultRegistration.mode === 'unregistered',
            [resultRegistration.location?.id])
      ))
    } else {
      add('resultConfiguration', gate('resultConfiguration', operation.resultMode === 'managed' ?
        msg('operation.athenaManagedResults') : msg('operation.athenaResultModeMissing'), source.athenaLimits))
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
            msg('operation.filePermissionScope'), source.fileCredentials, [table.id])
        )
      }
    }
    const uncertain = !schema || canSelect.status === 'unknown' ||
      full.some(clause => clause.status === 'unknown') || fullRead && rls?.status !== 'active' ||
      (entry?.missing?.status === 'unknown' || entry?.missing === 'unknown')
    return { decision: together(canSelect, finding('filePermission', uncertain ? 'unknown' : 'deny',
      msg('operation.filePermissionRequired'), source.fileCredentials, [table.id])) }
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
        knownForeignRegion ? msg('operation.fileCrossRegionUnsupported') : msg('operation.filePrimaryLocationMissing'), source.fileCredentials, [id]))
      return finish()
    }
    if (tables[1] && locationPath(tables[1]) === locationPath(table)) {
      check('filePath', finding('filePath', 'deny', msg('operation.fileLocationConflict'), source.fileCredentials,
        tables.filter(item => locationPath(item) === locationPath(table)).map(item => item.id), 'R8', 'inputConflict'))
      return finish()
    }
    check('filePath', finding('filePath', 'allow', msg('operation.fileClosestTableLocation'), source.fileCredentials, [table.id]))
    if (target && target.id !== table.id && target.targetId !== table.id) {
      check('fileTarget', finding('fileTarget', 'deny', msg('operation.fileTargetMismatch'), source.fileCredentials, [id, table.id]))
    }
    if (actor && table.account !== identity(actor)?.account) {
      check('fileLink', engineLink(table, actor, target?.type === 'tableLink' ? target : object(operation.linkId),
        { explicit: target?.type === 'tableLink' || operation.linkId !== undefined }))
    }
    check('fileRegion', gate('fileRegion', msg('operation.fileSameRegion'), source.fileCredentials, region ? region === table.region : undefined, [table.id]))
    const registrationInfo = registration(table)
    const { location, mode, conflict, evidence } = registrationInfo
    const enabled = mode === 'lf' ? true :
      mode === 'hybrid' ? api.entry(table.id, actor)?.hybrid?.storage === 'lf' ? true :
        api.entry(table.id, actor)?.hybrid?.storage === 'iam' ? false : undefined :
        mode === 'unregistered' ? false : undefined
    check('fileRegistration', conflict ? { status: 'unknown', evidence } : together({ ...skip, evidence },
      gate('fileRegistration', msg('operation.fileLocationRegistration'), source.fileCredentials, enabled, [table.id, location?.id])))
    check('ownerRegistration', gate('ownerRegistration', msg('operation.fileOwnerRegistration'), source.fileCredentials,
      location?.ownerRegistered, [table.id, location?.id]))
    check('fta', gate('fta', msg('operation.fileFullTableAccess'), source.fileCredentials, operation.fta ?? location?.fta, [table.id]))
    const format = table.format?.toLowerCase()
    check('fileClient', gate('fileClient', msg('operation.fileClientSupport'), source.fileCredentials,
      type === 'EmrS3GetObject' && operation.mode === 'fgac' || format === 'iceberg' ? false :
        ['hive', 'hudi', 'delta', 'deltalake'].includes(format) ? true : undefined, [table.id]))
    check('getDataAccess', iam('lakeformation:GetDataAccess', '*', actor, 'getDataAccess'))
    const range = fullFilePermission(table, actor)
    check('filePermission', range.decision)
    const registrationActor = location?.registrationRoleId ?? location?.roleId ?? table.registrationRoleId
    check('registrationStorage', together(
      registeredRead(table, location, registrationActor ?? null, 'registrationStorage', s3Path(operation.path, { exact: true }),
        operation.access === 'WRITE' ? 's3:PutObject' : 's3:GetObject'),
      gate('registrationRoleTrust:' + table.id, msg('operation.registrationRoleTrust'), source.lakeRole,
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
      const accessGrants = gate('s3AccessGrants', msg('operation.emrDirectS3AccessGrants'), source.fileEmr)
      if (operation.s3AccessGrantsConfigured === true && accessGrants.status !== 'notApplicable') {
        add('finalAccess', accessGrants)
      } else {
        add('finalAccess', operation.accessPath === 'table' ?
          gate('tableNameAccess', msg('operation.emrTableNameAccess'), source.fileEmr) : readWithCaller(actor))
      }
      return
    }
    const version = /^(?:emr-(?:spark-)?)?(\d+)\.(\d+)\.\d+$/.exec(String(operation.engineVersion ?? ''))
    const supported = version ? Number(version[1]) > 7 || Number(version[1]) === 7 && Number(version[2]) >= 13 : undefined
    const versionCheck = supported === false ?
      finding('emrPluginVersion', 'deny', msg('operation.emrPluginMinVersion'), source.fileEmr) :
      gate('emrPluginVersion', msg('operation.emrPluginVersion'), source.fileEmr, supported)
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
    const access = gate('s3AccessGrants', msg('operation.emrFallbackS3AccessGrants'), source.fileEmr,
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
  // The tags as recorded. The ones in `index` also carry the fields of their Catalog.
  const recordedTags = () => [...resources, ...(snapshot.lfTags ?? []).map(tag => ({ ...tag, type: 'lfTag' }))]
    .filter(item => item.type === 'lfTag' && typeof (item.key ?? item.name) === 'string')
  // AWS: full administrators manage LF-Tag expressions without a grant. Applied only when every record is plain: live, in the one live root Catalog of the
  // caller's account and Region, under live Catalogs without links, and with one live tag for each key. Otherwise the recorded grants decide.
  const administers = (root, records, expression) => {
    const inScope = item => ['account', 'region'].every(key => item[key] === undefined || item[key] === root[key])
    const chain = item => [...ancestry(item), ...ancestry(object(item.catalogId))]
    const plain = (item, kind) => item?.type === kind && Boolean(chain(item).includes(root) || item.account && item.region) &&
      chain(item).every(part => inScope(part) && !deleted(part) &&
        [part.parentId, part.catalogId].every(above => above === undefined || object(above)?.type === 'catalog'))
    const plainTag = ([key, values]) => {
      const live = recordedTags().filter(item => (item.key ?? item.name).toLowerCase() === key.toLowerCase() &&
        (inScope(item) || chain(item).includes(root)) && !chain(item).some(deleted))
      const lists = [live[0]?.values, live[0]?.tagValues].filter(list => list !== undefined)
      if (live.length !== 1 || !plain(live[0], 'lfTag') || !lists.every(list => Array.isArray(list) && list.every(value => typeof value === 'string'))) return false
      const [listed, other = listed] = lists.map(list => list.map(value => value.toLowerCase()).sort())
      return JSON.stringify(listed) === JSON.stringify(other) && (!listed || values.every(value => listed.includes(value.toLowerCase())))
    }
    return principal.admin === 'full' && Boolean(root) && rootCatalog({ account: principal.account, region: root.region }) === root &&
      [query.region, operation.region].every(value => !value || value === root.region) && records.every(record => plain(...record)) &&
      (expression === undefined || isTagExpression(expression) && Object.entries(expression).every(plainTag))
  }
  const tagChecks = (expression, action, owner, adminDecision) => {
    if (!owner?.account || !owner.region) return unresolved('tagCatalog', owner?.id)
    if (expression === undefined) {
      return missing('tagValues', msg('operation.tagExpressionMissing'), source.expression, [owner?.id])
    }
    if (!isTagExpression(expression)) return finding('tagValues', 'deny', msg('operation.tagExpressionInvalid'),
      source.expression, [owner.id], 'R9', 'invalidInput')
    const checks = []
    for (const [key, values] of Object.entries(expression)) {
      const candidates = (adminDecision ? recordedTags() : [...index.values()]).filter(item => item.type === 'lfTag' && item.account === owner.account &&
        item.region === owner.region && String(item.key ?? item.name).toLowerCase() === key.toLowerCase())
      for (const value of values) {
        const matches = candidates.filter(tag => {
          const vocabulary = tag.values ?? tag.tagValues
          return !Array.isArray(vocabulary) || vocabulary.some(item => typeof item === 'string' && item.toLowerCase() === value.toLowerCase())
        })
        const scopeId = 'tag:' + key + ':' + value
        if (!matches.length) {
          checks.push(finding(scopeId, complete(snapshot, 'resources', owner) ? 'deny' : 'unknown',
            msg('operation.tagValueMissing', { key, value }), source.expression, candidates.map(tag => tag.id), 'R9'))
          continue
        }
        checks.push(either(matches.map(tag => {
          const entry = api.entry(tag.id, principalId)
          const paths = entry?.paths?.filter(path => path.action === action)
          const scoped = paths?.some(path => Array.isArray(path.grant?.tagValues))
          const available = paths?.filter(path => !path.grant?.tagValues || path.grant.tagValues.some(candidate =>
            candidate === '*' || typeof candidate === 'string' && candidate.toLowerCase() === value.toLowerCase()))
          const fallback = entry?.missing ?? missing(scopeId, msg('operation.tagValuePermissionUnconfirmed', { key, value }), source.expression, [tag.id])
          const explicit = scoped ? either([...(available ?? []).map(path => path.decision), fallback], fallback) : permission(tag, action)
          const grant = !adminDecision || deleted(tag) ? explicit : tag.values ?? tag.tagValues ? adminDecision :
            missing(scopeId, msg('operation.tagValueMissing', { key, value }), source.expression, [tag.id])
          const resolved = own(operation.evidence, scopeId)
          if (resolved === undefined) return grant
          return together(grant, gate(scopeId, msg('operation.tagValuePermissionScope', { key, value }), source.expression, undefined, [tag.id]))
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
      add('rootCatalog', finding('expressionCatalogScope', 'deny', msg('operation.expressionRootScopeMismatch'),
        source.expression, [root.id, specifiedCatalog?.id, expression?.id], 'R9', 'inputConflict'))
      add('managementIam', lfIam(type))
      return
    }
    const action = { UpdateLFTagExpression: 'ALTER', DeleteLFTagExpression: 'DROP', GetLFTagExpression: 'DESCRIBE', ListLFTagExpressions: 'DESCRIBE' }[type]
    const tagged = creating || updating
    const body = tagged ? operation.expression ?? operation.proposedResource?.expression : undefined
    const tagValues = adminDecision => tagChecks(body, 'GRANT_WITH_LF_TAG_EXPRESSION', root, adminDecision)
    const granted = creating ? permission(root, 'CREATE_LF_TAG_EXPRESSION') : permission(expression, action)
    const explicit = granted.status === 'allow' && (!tagged || tagValues().status === 'allow')
    const adminDecision = action !== 'DESCRIBE' && !explicit &&
      administers(root, [[specifiedCatalog ?? root, 'catalog'], creating ? [root, 'catalog'] : [expression, 'lfTagExpression']], body) ?
      finding('expressionAdmin', 'allow', msg('operation.expressionAdmin'), source.expressionAdmin, [root.id], 'R9') : undefined
    if (creating) {
      add('rootCatalog', together(adminDecision ?? granted, finding('rootCatalog', root ? 'allow' : 'unknown',
        msg('operation.expressionRootPermission'), source.expression, [root?.id], 'R9')))
    } else {
      add('expressionPermission', adminDecision ?? granted)
    }
    if (tagged) add('tagValues', tagValues(adminDecision))
    add('managementIam', lfIam(type))
  }

  const policyManagement = () => {
    const policy = snapshot.rlsPolicies?.find(candidate => candidate.id === id) ??
      (target?.type === 'rlsPolicy' ? target : undefined)
    const indexedPolicy = policy && api.entry(policy.id, principalId)?.resource
    if (indexedPolicy && indexedPolicy.type !== 'rlsPolicy') {
      return add('policyPermission', finding('policyPermission', 'deny', msg('input.field.uniqueId', { path: policy.id }),
        source.rls, [policy.id], 'R9', 'inputConflict'))
    }
    const creating = type === 'CreateRLSPolicy'
    const updating = type === 'UpdateRLSPolicy'
    const attachments = ['AttachRLSPolicy', 'DetachRLSPolicy', 'ListRLSPolicyAttachments'].includes(type)
    const catalog = policy ? catalogOf(policy) ?? (!policy.catalogId && !policy.parentId && policy.account ? rootCatalog(policy) : undefined)
      : operation.catalogId ? object(operation.catalogId) : rootCatalog()
    if (policy) {
      const persistedCatalogId = policy.catalogId ?? catalog?.id
      if (policy.catalogId && catalog && catalog.id !== policy.catalogId
          || persistedCatalogId && operation.catalogId !== undefined && operation.catalogId !== persistedCatalogId) {
        return add('policyCatalog', finding('policyCatalog', 'deny', msg('operation.rlsPolicyCatalogMismatch'),
          source.rls, [policy.id, persistedCatalogId, catalog?.id, operation.catalogId], 'R9', 'inputConflict'))
      }
      if (!catalog && operation.catalogId !== undefined) add('policyCatalog', unresolved('policyCatalog', persistedCatalogId))
    }
    const localAdmin = principal.admin === 'full' && catalog?.account === principal.account &&
      (policy ? !policy.account || policy.account === principal.account : creating || type === 'ListRLSPolicies')
    const adminPolicy = finding('policyAdmin', 'allow', msg('operation.rlsAdminPolicy'), source.rls, [catalog?.id, policy?.id], 'R9')
    const action = attachments ? 'ASSOCIATE' : ({ UpdateRLSPolicy: 'ALTER', DeleteRLSPolicy: 'DROP' })[type] ?? 'DESCRIBE'
    add('policyPermission', localAdmin ? adminPolicy : creating ? permission(catalog, 'CREATE_RLS_POLICY') : permission(policy, action))
    add('managementIam', lfIam(type))
    if (attachments) {
      const tableId = operation.tableId ?? operation.selector?.resourceId
      const table = object(tableId)
      if (type === 'AttachRLSPolicy' && tableId !== undefined) {
        if (!table) return add('attachmentTarget', unresolved('attachmentTarget', tableId))
        const gone = deleted(table)
        if (table.type !== 'table' || gone) {
          return add('attachmentTarget', finding('attachmentTarget', 'deny', msg('operation.rlsAttachmentTableRequired'),
            source.rlsAttachments, [policy?.id, table.id, gone?.id], 'R9'))
        }
      }
      const adminAttachment = localAdmin && (table?.account === principal.account || operation.expression ||
        type === 'ListRLSPolicyAttachments' && !operation.tableId && !operation.selector)
      add('attachmentTarget', adminAttachment ? adminPolicy : table ? permission(table, 'ALL', principalId, true) :
        operation.expression ? tagChecks(operation.expression, 'MANAGE_TAG_POLICY', catalog) :
          unresolved('attachmentTarget', operation.tableId))
      if (type === 'AttachRLSPolicy' && table && policy) {
        const schema = validateAttachmentColumns(policy, table)
        add('attachmentSchema', finding('attachmentSchema', schema.status, schema.code ? msg(schema.code, schema.params) : msg('operation.rlsAttachmentSchemaMatches'),
          source.rlsAttachments, [policy.id, table.id], 'R9'))
      }
      return
    }
    if (!creating && !updating) return
    const references = operation.references ?? operation.referenceTableIds ?? operation.proposedResource?.referenceTableIds
    const predicate = operation.predicate ?? operation.proposedResource?.predicate ??
      (updating ? policy?.predicate : undefined)
    const referenceIds = Array.isArray(references) ? references.map(reference =>
      typeof reference === 'string' ? reference : reference?.tableId ?? reference?.id) : []
    const resolveReferenceTable = parts => {
      const [account, databaseName, tableName] = parts.length === 2 ? [principal.account, ...parts] : parts
      if (account !== principal.account || !databaseName || !tableName) return undefined
      const matches = resources.filter(table => {
        const database = parent(table)
        if (!catalog || catalogOf(table)?.id !== catalog.id || !['database', 'databaseLink'].includes(database?.type) ||
          table.account !== principal.account || !tableTypes.has(table.type) || deleted(table)) return false
        return databaseName.toLowerCase() === database.name.toLowerCase() && tableName.toLowerCase() === table.name.toLowerCase()
      })
      return matches.length === 1 ? matches[0] : undefined
    }
    const syntax = predicate !== undefined && validatePredicate(predicate, {
      id: policy?.id, resolveReferenceTable,
      columns: updating ? policy?.attachmentColumns :
        operation.attachmentColumns ?? operation.proposedResource?.attachmentColumns ?? policy?.attachmentColumns
    }, { mode: 'RLS' })
    const tablesUnconfirmed = () => add('referenceTables',
      missing('referenceTables', msg('operation.rlsReferenceBindingsUnconfirmed'), source.rlsReferences, [policy?.id, ...referenceIds]))
    if (syntax && syntax.status !== 'allow') add('policyPredicate', syntax)
    if (syntax && principal.account && syntax.referenceTables.some(parts => parts.length === 3 && /^\d{12}$/.test(parts[0]) && parts[0] !== principal.account)) {
      return add('referenceTables', finding('referenceTables', 'deny', msg('operation.rlsReferenceTableRequirements'), source.rlsReferences, [policy?.id, ...referenceIds], 'R9'))
    }
    if (references !== undefined && !Array.isArray(references) || !predicate && !referenceIds.length) return tablesUnconfirmed()
    if (syntax?.hasSubquery && syntax.status === 'allow') {
      const resolved = syntax.referenceTables.map(parts => resolveReferenceTable(parts)?.id)
      const expected = new Set(resolved)
      const supplied = new Set(referenceIds)
      if (!syntax.referencesResolved || !resolved.length ||
        !referenceIds.length || expected.has(undefined) || expected.size !== supplied.size ||
        [...expected].some(tableId => !supplied.has(tableId))) return tablesUnconfirmed()
    }
    const same = (sqlName, name) => !name || sqlName.toLowerCase() === name.toLowerCase()
    for (const referenceId of referenceIds) {
      const table = object(referenceId)
      if (!table) {
        add('referenceTables', unresolved('referenceTable', referenceId))
        continue
      }
      // While the predicate is unresolved, only a table that its SQL names, in any Catalog or state, can decide the answer.
      if (syntax?.status === 'unknown' && syntax.referenceTables.length &&
        !syntax.referenceTables.some(parts => same(parts.at(-1), table.name) && same(parts.at(-2), parent(table)?.name))) {
        tablesUnconfirmed()
        continue
      }
      const refCatalog = catalogOf(table)
      const registered = registration(table).mode
      const suitable = table.type !== 'table' || deleted(table) || table.account !== principal.account ||
        catalog && refCatalog && catalog.id !== refCatalog.id || registered === 'unregistered' ? false :
        !catalog || !refCatalog || !['lf', 'hybrid'].includes(registered) ? undefined : true
      add('referenceTable:' + table.id, together(
        gate('referenceTable:' + table.id, msg('operation.rlsReferenceTableRequirements'), source.rlsReferences, suitable, [policy?.id, table.id]),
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
    add('udf', gate('udf', msg('operation.udfGovernanceRequired'), source.udf, governed, [item.id]))
    const rawVersion = String(operation.engineVersion ?? '').replace(/^emr-spark-/, '')
    const version = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(rawVersion)
    const [major, minor] = version ? version.slice(1).map(Number) : []
    let supported
    if (platform === 'emrEks') supported = false
    if (version && platform === 'emrServerless') supported = major === 7 && minor >= 14 || major === 8 && minor >= 2
    if (version && platform === 'emrEc2') supported = major === 8 && minor >= 2
    if (version && platform === 'glue') supported = major >= 6 && (major > 6 || minor >= 1)
    add('udfEngine', gate('udfEngine', msg('operation.udfEngineSupport'), source.udfEmr,
      supported === false || operation.mode && !['fgac', 'fta'].includes(operation.mode) ? false :
        supported === true && ['fgac', 'fta'].includes(operation.mode) ? true : undefined, [item.id]))
    add('udfDeclared', gate('udfDeclared', msg('operation.udfDeclaredArn'), source.udfEmr, operation.udfDeclared, [item.id]))
    if (platform === 'emrEc2') add('udfApproved', gate('udfApproved', msg('operation.udfEc2ApprovedArn'), source.udfEmr,
      operation.udfApproved, [item.id]))
    const mechanism = operation.shareMechanism
    if (crossAccount) {
      const shared = mechanism === 'emr' && ['emrServerless', 'emrEc2'].includes(platform) ? true : undefined
      add('udfShare', mechanism?.toLowerCase() === 'ram' ?
        finding('udfShare', 'deny', msg('operation.udfRamShareUnsupported'), source.udf, [item.id], 'R6') :
        gate('udfShare', msg('operation.udfEmrCrossAccountGrant'), source.udfEmr, shared, [item.id]))
    }
    const recorded = permission(item, 'EXECUTE', actor)
    const observe = value => gate('udfExecute', msg('operation.udfExecuteObserved'), source.udfEmr, value, [item.id, actor])
    const observed = crossAccount && mechanism?.toLowerCase() !== 'ram' && own(operation.evidence, 'udfExecute') !== undefined
    const conflicting = recorded.status === 'unknown' && recorded.evidence.some(item => item.kind === 'inputConflict')
    add('udfExecute', !observed || conflicting && observe().status === 'allow' ? recorded :
      observe(observe().status === 'unknown' ? undefined : { allow: true, deny: false }[recorded.status]))
    add('udfMetadata', glueIam('GetUserDefinedFunction', item, actor, { metadata: true }))
    add('udfArtifact', gate('udfArtifact', msg('operation.udfArtifactAccess'), source.udfEmr, operation.udfArtifact, [item.id]))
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
    const expression = selector.expressionId && savedExpressionRecords(snapshot).get(selector.expressionId)
    const resourceId = selector.resourceId ?? selector.databaseId ?? selector.catalogId ?? catalogOf(expression)?.id
    const resource = object(resourceId) ?? api.entry(resourceId, principalId)?.resource
    const recipientId = grant.recipientId ?? grant.principalId ?? operation.recipientId
    const recipient = identity(recipientId) ?? snapshot.principals?.find(item => recipientId && item.arn === recipientId) ??
      (/^\d{12}$/.test(recipientId) ? { id: recipientId, account: recipientId, type: 'account' } : undefined)
    add('grant', result)
    add('grantIam', lfIam('GrantPermissions'))
    const producer = resource?.account ?? grant.producerAccount ?? operation.producerAccount
    const external = recipient?.account && producer && (recipient.account !== producer || ['organization', 'ou'].includes(recipient.type))
    const downstream = principal.account !== producer && recipient?.account === principal.account
    const mechanism = grant.mechanism ?? grant.shareMechanism
    if (external && !downstream && resource?.type !== 'location' && (resource?.type !== 'udf' || typeof mechanism === 'string' && mechanism.toLowerCase() === 'ram')) {
      add('grantRam', gate('grantRam', msg('operation.grantRamPrerequisites'), source.grant,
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
  } else add('operation', gate('operation', msg('operation.operationUnmodeled', { operation: type }), source.lakeStorage))

  return { ...together(...steps), steps, ...details }
}
