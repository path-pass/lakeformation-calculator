import { msg } from './diagnostics.mjs'
import { validatePredicate } from './rows.mjs'
import { normalizeTags, tagChecks, isTagExpression, savedExpression, savedExpressionRecords } from './lf-tag-input.mjs'
import { lookupRequestAttribute, matchRequestAttribute } from './request-attributes.mjs'
import { catalogIdFor, coversS3Path, deletedGlueObject, evaluateShare, locationPrefix, registrationFor, registrationLocations, shareResourceIds, tagPolicyScope } from './resource-facts.mjs'
import { evidenceId, recordIds } from './evidence.mjs'

const docs = 'https://docs.aws.amazon.com/lake-formation/latest/dg/'
const sources = {
  R1: 'lf-permissions-reference.html', R2: 'lf-tag-considerations.html', R3: 'implicit-permissions.html',
  R4: 'data-filtering-notes.html', R5: 'required-permissions-for-grant.html',
  R6: 'cross-account-permissions.html', R7: 'hybrid-access-workflow.html',
}
const adminConflict = [
  { url: docs + 'implicit-permissions.html', quote: 'Have Describe access to all resources in the Data Catalog except for resources shared from another account directly to a different principal.' },
  { url: docs + 'permissions-reference.html', quote: "data lake administrators added after database creation can grant permissions but don't automatically have data access permissions such as SELECT or DESCRIBE." },
]
const includeConflict = [
  { url: docs + 'data-filtering-notes.html', quote: 'To grant SELECT with the grant option and column filtering, you must use an include list, not an exclude list.' },
  { url: docs + 'lf-permissions-reference.html#perms-select', quote: "When granting SELECT, you can't include the grant option if column filtering is applied." },
]
const datashareSource = { url: docs + 'notes-rs-datashare.html' }
const udfSources = [
  { url: docs + 'governing-user-defined-functions.html' },
  { url: 'https://docs.aws.amazon.com/emr/latest/ReleaseGuide/emr-spark-fgac-governed-udfs.html' },
]
const permissions = {
  catalog: ['ALTER', 'CREATE_DATABASE', 'DESCRIBE', 'DROP'],
  database: ['ALTER', 'CREATE_TABLE', 'DESCRIBE', 'DROP'],
  table: ['ALTER', 'DELETE', 'DESCRIBE', 'DROP', 'INSERT', 'SELECT'],
  view: ['DESCRIBE', 'DROP', 'SELECT'],
  udf: ['ALTER', 'DESCRIBE', 'DROP', 'EXECUTE'],
  tableLink: ['DESCRIBE', 'DROP'],
  databaseLink: ['DESCRIBE', 'DROP'],
  catalogLink: ['ALTER', 'CREATE_DATABASE', 'DESCRIBE', 'DROP'],
  location: ['DATA_LOCATION_ACCESS'],
  lfTag: ['ALTER', 'DROP', 'DESCRIBE', 'ASSOCIATE', 'GRANT_WITH_LF_TAG_EXPRESSION', 'MANAGE_TAG_POLICY'],
  lfTagExpression: ['ALTER', 'DROP', 'DESCRIBE', 'GRANT_WITH_LF_TAG_EXPRESSION'],
  rlsPolicy: ['ALTER', 'DROP', 'DESCRIBE', 'ASSOCIATE'],
  filter: ['DESCRIBE', 'DROP'],
}
const catalogPermissions = ['CREATE_CATALOG', 'CREATE_LF_TAG', 'CREATE_LF_TAG_EXPRESSION', 'MANAGE_TAG_POLICY', 'CREATE_RLS_POLICY', 'SUPER_USER']
const catalogTypes = ['catalog', 'catalogLink']
const dataTypes = ['table', 'view']
const mutations = ['ALTER', 'DROP', 'DELETE', 'INSERT']
const iamTypes = ['iamUser', 'iamRole', 'iamSession']
const aggregateTypes = ['account', 'organization', 'ou']
const known = status => ({ status, evidence: [] })
const mapById = (records = []) => new Map(records.map(record => [record.id, record]))
const unique = items => [...new Set(items)]
const intersection = (a, b) => a.filter(item => b.includes(item))
const actions = input => unique((input ?? []).map(action => action === 'GRANT_WITH_LF_TAG' || action === 'GrantWithLFTagExpression' ? 'GRANT_WITH_LF_TAG_EXPRESSION' : action === 'SUPER' ? 'ALL' : action))

function includePrincipal(principals, principal) {
  principals.set(principal.id, principal)
  if (principal.arn) principals.set(principal.arn, principal)
}

function result(status, rule, descriptor, records = [], details = {}) {
  const ids = recordIds(records)
  return {
    status,
    evidence: [{ id: evidenceId(descriptor.code, ids, rule, status, descriptor.params, details.kind, details.sources), rule, ...descriptor, records: ids, sources: [{ url: docs + sources[rule] }], ...details }],
  }
}

function combine(kind, decisions, fallback = known(kind === 'and' ? 'allow' : 'deny')) {
  const options = decisions.length ? decisions : [fallback]
  const priority = kind === 'and' ? ['deny', 'unknown', 'allow'] : ['allow', 'unknown', 'deny']
  return {
    status: priority.find(state => options.some(option => option.status === state)) ?? 'notApplicable',
    evidence: [...new Map(options.flatMap(option => option.evidence).map(item => [item.id, item])).values()],
  }
}

const every = (...decisions) => combine('and', decisions)
const any = (decisions, fallback) => combine('or', decisions, fallback)

function completeness(ctx, set, resource) {
  const state = ctx.snapshot.completeness?.[set]
  return typeof state === 'string'
    ? state
    : state?.[resource.id] ?? state?.[catalogId(ctx, resource)] ?? state?.[resource.account] ?? state?.default
}

function contextFor(snapshot) {
  const resources = mapById(snapshot.resources)
  const principals = new Map()
  for (const principal of snapshot.principals ?? []) includePrincipal(principals, principal)
  for (const location of snapshot.locations ?? []) {
    const existing = resources.get(location.id)
    resources.set(location.id, { ...location, type: 'location', ...existing })
  }
  for (const kind of ['filters', 'expressions', 'rlsPolicies', 'lfTags']) {
    for (const item of snapshot[kind] ?? []) {
      if (resources.has(item.id)) continue
      const parent = resources.get(item.tableId ?? item.catalogId)
      resources.set(item.id, {
        ...item, columns: undefined, parentId: item.parentId ?? parent?.id, account: item.account ?? parent?.account,
        region: item.region ?? parent?.region, catalogId: item.catalogId ?? parent?.catalogId,
        type: { filters: 'filter', expressions: 'lfTagExpression', rlsPolicies: 'rlsPolicy', lfTags: 'lfTag' }[kind],
      })
    }
  }
  const sharedResources = new Map()
  const unscopedShares = new Map()
  for (const share of snapshot.shares ?? []) {
    const ids = shareResourceIds(share)
    const index = ids.length ? sharedResources : unscopedShares
    for (const id of ids.length ? ids : [share.consumerAccount ?? share.recipientAccount]) {
      if (!index.has(id)) index.set(id, [])
      index.get(id).push(share)
    }
  }
  return {
    snapshot, resources, principals, locations: registrationLocations(snapshot), grants: mapById(snapshot.grants),
    filters: mapById(snapshot.filters), expressions: savedExpressionRecords(snapshot), shares: mapById(snapshot.shares),
    ancestors: new Map(), catalogIds: new Map(), tags: new Map(), compatibility: new Map(), regions: new Map(), registrations: new Map(), deleted: new Map(),
    sharedResources, unscopedShares,
  }
}

function ancestors(ctx, resource) {
  if (ctx.ancestors.has(resource.id)) return ctx.ancestors.get(resource.id)
  const chain = []
  const seen = new Set([resource.id])
  let current = resource
  while (current) {
    const id = current.parentId ?? current.catalogId
    if (!id || seen.has(id)) break
    seen.add(id)
    const parent = ctx.resources.get(id)
    if (!parent || parent.account !== resource.account || parent.region !== resource.region) break
    chain.push(parent)
    current = parent
  }
  ctx.ancestors.set(resource.id, chain)
  return chain
}

function catalogId(ctx, resource) {
  if (!ctx.catalogIds.has(resource.id)) ctx.catalogIds.set(resource.id, catalogIdFor(resource, ctx.resources))
  return ctx.catalogIds.get(resource.id)
}

function inactive(ctx, resource) {
  if (!ctx.deleted.has(resource.id)) ctx.deleted.set(resource.id, deletedGlueObject(ctx.snapshot, resource, ctx.resources))
  return ctx.deleted.get(resource.id)
}

function isDatashare(ctx, resource) {
  return [resource, ...ancestors(ctx, resource)].some(item => item.federation === 'redshiftDatashare')
}

function knownRegions(ctx, account) {
  if (!ctx.regions.has(account)) {
    ctx.regions.set(account, unique([...ctx.resources.values()].filter(item => item.account === account).map(item => item.region).filter(Boolean)))
  }
  return ctx.regions.get(account)
}

export function matchesTags(expression, tags) {
  return isTagExpression(expression) && tagChecks(normalizeTags(expression), normalizeTags(tags)).every(status => status === 'allow')
}

function tagsFor(ctx, resource) {
  if (!ctx.tags.has(resource.id)) {
    const tagged = [...ancestors(ctx, resource).toReversed(), resource].filter(item => item.tags)
    const lfTags = Object.fromEntries(tagged.flatMap(item => Object.entries(normalizeTags(item.tags))
      .map(([key, values]) => [key, { values, resourceId: item.id }])))
    const valuesOf = assignments => Object.fromEntries(Object.entries(assignments)
      .map(([key, assignment]) => [key, assignment.values]))
    const columnLfTags = Object.fromEntries((resource.columns ?? []).filter(column => Object.keys(column.tags ?? {}).length)
      .map(column => [column.name, Object.fromEntries(Object.entries(normalizeTags(column.tags))
        .map(([key, values]) => [key, { values, resourceId: resource.id, column: column.name }]))]))
    const columnTags = Object.fromEntries(Object.entries(columnLfTags).map(([name, assignments]) => [name, valuesOf(assignments)]))
    ctx.tags.set(resource.id, { tags: valuesOf(lfTags), columnTags, lfTags, columnLfTags, tagRecords: tagged.map(item => item.id) })
  }
  return ctx.tags.get(resource.id)
}

function expressionFor(ctx, selector) {
  const saved = ctx.expressions.get(selector?.expressionId)
  const expression = selector?.expression ?? savedExpression(saved)
  return isTagExpression(expression) ? expression : undefined
}

function withinLocation(ctx, parent, child) {
  return parent.type === 'location' && child.type === 'location' && parent.account === child.account
    && parent.region === child.region
    && (parent.registrationCatalogId ?? catalogId(ctx, parent)) === (child.registrationCatalogId ?? catalogId(ctx, child))
    && coversS3Path(locationPrefix(parent).prefix, locationPrefix(child).prefix)
}

function scopeMatch(ctx, selector, resource, grant) {
  if (!selector) return null
  const names = (resource.columns ?? []).map(column => column.name)
  const matched = { decision: known('allow'), columns: names, predicates: [], partial: false }
  if (selector.type === 'named') {
    const target = ctx.resources.get(selector.resourceId)
    if (selector.resourceId === resource.id || target && withinLocation(ctx, target, resource)) return matched
    if (target?.type !== 'catalog' || !actions(grant?.permissions).includes('SUPER_USER')) return null
    if (resource.account === target.account && resource.region === target.region && ['catalog', 'database', 'table', 'view'].includes(resource.type)
      && ancestors(ctx, resource).some(parent => parent.id === target.id)) return { ...matched, inheritedSuper: true }
    return null
  }
  if (selector.type === 'allTables') return resource.type === 'table' && resource.parentId === selector.databaseId ? matched : null
  if (selector.type === 'anyTable') return resource.type === 'table' && catalogId(ctx, resource) === selector.catalogId ? matched : null
  if (selector.type !== 'tagPolicy' || resource.type !== (selector.resourceType ?? 'table')) return null
  const definition = ctx.expressions.get(selector.expressionId)
  const scope = tagPolicyScope(selector, definition, resource, ctx.resources, catalogId(ctx, resource))
  if (!scope) return null
  const account = grant?.account ?? grant?.producerAccount ?? ctx.shares.get(grant?.shareId)?.producerAccount ?? scope.account ?? ctx.principals.get(grant?.grantorId)?.account ?? ctx.principals.get(grant?.principalId)?.account
  const region = grant?.region ?? scope.region
  if (account && account !== resource.account || region && region !== resource.region) return null
  const expression = expressionFor(ctx, selector)
  const { tags, columnTags, tagRecords } = tagsFor(ctx, resource)
  const ids = [grant?.id, resource.id, selector.expressionId, ...tagRecords]
  if (!expression || account === undefined) return { ...matched, decision: result('unknown', 'R2', msg('grant.tagExpressionScope'), ids) }
  const normalized = normalizeTags(expression)
  const keys = Object.keys(normalized)
  if ([tags, ...Object.values(columnTags)].some(assignments => keys.some(key => Object.hasOwn(assignments, key) && assignments[key] === undefined))) {
    return { ...matched, decision: result('unknown', 'R2', msg('grant.invalidTagAssignment'), ids, { kind: 'inputConflict' }) }
  }
  const tableMatched = tagChecks(normalized, tags).every(status => status === 'allow')
  const columns = resource.type === 'table' ? names.filter(name => Object.hasOwn(columnTags, name)
    ? tagChecks(normalized, tags, columnTags[name]).every(status => status === 'allow') : tableMatched) : names
  if (!tableMatched && !columns.length) {
    if (['partial', 'unknown'].includes(completeness(ctx, 'tags', resource))) return { ...matched, decision: result('unknown', 'R2', msg('grant.partialTagAssignments'), ids) }
    return null
  }
  if (resource.type === 'table' && !names.length && !Array.isArray(resource.columns)) {
    return { ...matched, decision: result('unknown', 'R2', msg('grant.missingTagColumns'), ids) }
  }
  if (!region && knownRegions(ctx, account).length > 1) {
    return { ...matched, columns, partial: columns.length !== names.length, decision: result('unknown', 'R2', msg('grant.ambiguousTagRegion'), ids) }
  }
  return { ...matched, columns, partial: columns.length !== names.length, decision: result('allow', 'R2', msg('grant.tagExpressionMatched'), ids) }
}

function conditionMatch(condition, principal, query, rule, ids) {
  if (!condition) return known('allow')
  if (principal.type === 'identityCenter') return result('deny', rule, msg('grant.unsupportedIdentityCenterAbac'), ids)
  if (condition.status && ['allow', 'deny', 'unknown'].includes(condition.status)) return result(condition.status, rule, msg('grant.observedCondition'), ids)
  if (!condition.tags || !Object.keys(condition.tags).length) return result('unknown', rule, msg('grant.missingAttributeCondition'), ids)
  const checks = Object.entries(condition.tags).map(([key, values]) => {
    const status = matchRequestAttribute(principal, query.context, key, values)
    return result(status, rule, msg('grant.checkAttribute', { key }), ids)
  })
  return every(...checks)
}

function principalMatch(ctx, grant, principal, resource, query, accountOnly = false) {
  if (!grant.principalId) return null
  const recipient = ctx.principals.get(grant.principalId)
  if (recipient?.type === 'group' && recipient.groupType === 'iam') return null
  const ids = [grant.id, principal.id, recipient?.id]
  let matches = !!recipient && recipient.id === principal.id || grant.principalId === principal.id || principal.arn === grant.principalId
      || principal.roleId === grant.principalId || principal.roleArn === grant.principalId || recipient?.id === principal.roleId && !!principal.roleId
  if (grant.principalId === 'ALLIAMPrincipals') {
    matches = iamTypes.includes(principal.type) && principal.account === (grant.account ?? resource.account)
  } else if (grant.principalId === 'ALLPrincipals') {
    matches = !!grant.condition && iamTypes.includes(principal.type) && principal.account === (grant.account ?? resource.account)
  } else if (aggregateTypes.includes(recipient?.type) || /^\d{12}$/.test(grant.principalId)) {
    if (accountOnly && principal.admin !== 'full' && !matches) return null
    if (recipient?.type === 'organization' || recipient?.type === 'ou') {
      const memberships = principal.memberships ?? ctx.principals.get(principal.account)?.memberships
        ?? ctx.snapshot.accounts?.find(account => account.id === principal.account)?.memberships
      if (!matches && !memberships) return result('unknown', 'R6', msg('grant.missingOrganizationMembership'), ids)
      matches ||= memberships?.includes(recipient.id)
    } else {
      matches ||= principal.account === (recipient?.account ?? grant.principalId)
    }
  } else if (recipient?.type === 'group' && recipient.groupType !== 'iam' || principal.groups?.includes(grant.principalId) && !recipient) {
    matches ||= principal.groups?.some(group => group === grant.principalId || group === recipient?.id)
    if (!matches && principal.groups === undefined && ['identityCenter', 'quick', 'saml'].includes(principal.type)) {
      return result('unknown', 'R2', msg('grant.missingGroupMembership'), ids)
    }
  }
  if (!matches) return null
  const identity = result('allow', 'R2', msg('grant.principalMatched'), ids)
  if (principal.type === 'quick' || principal.type === 'identityCenter') {
    const mapped = query.context?.identityMapped ?? principal.identityMapped
    const integration = query.context?.integration ?? principal.integration
    const values = [mapped, integration]
    const status = values.includes(false) ? 'deny' : values.every(value => value === true) ? 'allow' : 'unknown'
    return every(identity, result(status, 'R2', msg('grant.checkIdentityMapping'), ids))
  }
  return identity
}

function columnScope(selection, resource, ids) {
  const columns = resource.columns ?? []
  const names = columns.map(column => column.name)
  if (!selection) return { columns: names, partial: false, decision: known('allow') }
  if (!Array.isArray(resource.columns)) return { columns: [], partial: true, decision: result('unknown', 'R4', msg('grant.missingColumnDefinitions'), ids) }
  const include = Array.isArray(selection.include)
  const exclude = Array.isArray(selection.exclude)
  const requested = selection.include ?? selection.exclude ?? []
  const fields = columns.map(column => {
    const path = column.path ?? column.nestedPath ?? [column.name]
    return { column, path, quoted: path.map(part => '"' + part.replaceAll('"', '""') + '"').join('.') }
  })
  const resolved = requested.map(name => fields.filter(({ column, quoted }) => column.name === name || quoted === name))
  const requestedFields = resolved.flat()
  const partitions = fields.filter(({ column }) => column.partitionKey)
  const invalid = include === exclude || resolved.some(matches => matches.length !== 1)
    || requestedFields.some(({ path }) => path.length > 5 || path.length > 1 && partitions.some(partition => partition.column.name === path[0]))
    || partitions.some(partition => exclude ? requestedFields.includes(partition) : !requestedFields.includes(partition))
  const within = (parent, child) => parent.path.length <= child.path.length && parent.path.every((part, i) => child.path[i] === part)
  const selected = fields.filter(field => include
    ? requestedFields.some(parent => within(parent, field))
    : requestedFields.every(excluded => !within(excluded, field) && !within(field, excluded)))
    .map(({ column }) => column.name)
  if (invalid || !selected.length) return { columns: selected, partial: true, decision: result('deny', 'R4', msg('grant.invalidColumnFilter'), ids) }
  return { columns: selected, partial: selected.length !== names.length, decision: result('allow', 'R4', msg('grant.columnFilterApplied'), ids) }
}

function resourceShareChecks(ctx, resource) {
  const keyKind = resource.encryption?.kind ?? resource.encryption?.type
  if (['awsGlue', 'awsManaged'].includes(keyKind)) return result('deny', 'R6', msg('grant.glueManagedKeyBlocksShare'), [resource.id], {
    sources: [{ url: docs + 'cross-account-prereqs.html' }, { url: 'https://docs.aws.amazon.com/glue/latest/dg/encrypt-glue-data-catalog.html' }],
  })
  const registration = resourceRegistration(ctx, resource)
  const compatible = compatibility(ctx, resource, [...ctx.grants.values()])
  if (compatible.status === 'allow') {
    if (registration.mode === 'lf') return result('deny', 'R7', msg('grant.shareRequiresRevokingIamAllowedPrincipals'), [resource.id], {
      sources: [{ url: docs + 'cross-account-prereqs.html' }],
    })
    if (registration.conflict) return { status: 'unknown', evidence: registration.evidence }
  }
  return known('allow')
}

function crossAccountGrantUnsupported(resource, action, grant, recipient) {
  return ['lfTagExpression', 'catalogLink', 'databaseLink', 'tableLink'].includes(resource.type)
    || (resource.type === 'database' && ['ALL', 'DROP'].includes(action))
    || (resource.type === 'filter' && action === 'DESCRIBE') || action === 'SUPER_USER'
    || recipient?.type === 'identityCenter' || Boolean(grant?.condition)
}

// How a UDF grant reaches the consumer: allow for EMR, deny for RAM, unknown for anything else it states, notApplicable when it states nothing.
function udfTransport(ctx, grant, resource) {
  const record = ctx.shares.get(grant.shareId)
  const ids = [grant.id, resource.id, record?.id]
  const modes = unique([grant.mechanism, grant.shareMechanism, record?.mechanism].filter(mode => mode != null && mode !== '')
    .map(mode => typeof mode === 'string' ? mode.toLowerCase() : undefined))
  if (modes.length > 1 || modes.length && !modes[0]) {
    return result('unknown', 'R6', msg('grant.emrUdfPathUnverified'), ids, { kind: 'inputConflict', sources: udfSources })
  }
  if (modes[0] === 'ram') return result('deny', 'R6', msg('grant.governedUdfRamUnsupported'), ids, { sources: udfSources })
  if (modes.length && modes[0] !== 'emr') return result('unknown', 'R6', msg('grant.emrUdfPathUnverified'), ids, { sources: udfSources })
  return known(modes.length ? 'allow' : 'notApplicable')
}

function sharing(ctx, grant, resource, recipient, action, proposed = false, consumerAccount) {
  const record = ctx.shares.get(grant.shareId)
  const ids = [grant.id, resource.id, record?.id]
  const account = recipient?.account ?? (/^\d{12}$/.test(grant.principalId) ? grant.principalId : undefined)
  const external = recipient?.type === 'organization' || recipient?.type === 'ou' || account && account !== resource.account
  if (!external) return known('allow')
  if (crossAccountGrantUnsupported(resource, action, grant, recipient)) {
    return result('deny', 'R6', msg('grant.crossAccountGrantUnsupported'), ids)
  }
  const aggregate = aggregateTypes.includes(recipient?.type) || /^\d{12}$/.test(grant.principalId)
  if (!grant.upstreamId && aggregate && !grantsOption(grant, action)) return result('deny', 'R6', msg('grant.aggregateShareRequiresOption'), ids)
  if (action === 'DATA_LOCATION_ACCESS') {
    const owner = resource.registrationCatalogId ?? resource.catalogId ?? resource.account
    const provided = grant.registrationCatalogId
    if (grant.upstreamId && provided !== owner) return result(provided === undefined ? 'unknown' : 'deny', 'R6', msg('grant.locationRegrantCatalog'), ids, {
      sources: [{ url: docs + 'regranting-locations.html' }],
    })
    if (!aggregate && !grant.upstreamId) return result('deny', 'R6', msg('grant.locationRegrantByRecipient'), ids)
    return result('allow', 'R6', msg('grant.locationAccessNoRam'), ids)
  }
  const prerequisite = resourceShareChecks(ctx, resource)
  if (prerequisite.status === 'deny') return prerequisite
  const aggregateOrg = ['ou', 'organization'].includes(recipient?.type)
  const associated = grant.selector?.type === 'named' && grant.selector.resourceId === resource.id && grant.effective !== false && !grant.revoked
  const actualShare = record && evaluateShare(record, resource, aggregateOrg ? consumerAccount : account, { associated })
  if (!proposed && actualShare?.status === 'deny') {
    return actualShare
  }
  if (!grant.upstreamId && !aggregate && proposed && grantsOption(grant, action)) {
    return result('deny', 'R6', msg('grant.externalPrincipalOptionUnsupported'), ids)
  }
  const transport = resource.type === 'udf' ? udfTransport(ctx, grant, resource) : known('notApplicable')
  if (['deny', 'unknown'].includes(transport.status)) return transport
  if (grant.upstreamId) return !proposed && actualShare ? every(prerequisite, actualShare) : prerequisite
  if (resource.type === 'udf' && !grant.upstreamId) {
    const observedEmr = transport.status === 'allow' && grant.effective === true && !proposed
    if (!observedEmr || action !== 'EXECUTE') {
      return result('unknown', 'R6', msg('grant.emrUdfPathUnverified'), ids, { sources: udfSources })
    }
    if (!record) return every(prerequisite, result('allow', 'R6', msg('grant.observedEmrUdfExecute'), ids, { sources: udfSources }))
  }
  if (proposed) return prerequisite
  if (actualShare) return every(prerequisite, actualShare)
  if (grant.effective === true && !grant.shareId) {
    return every(prerequisite, result('allow', 'R6', msg('grant.observedExternalGrant'), ids))
  }
  const missing = !record && completeness(ctx, 'shares', resource) === 'complete'
  return result(missing ? 'deny' : 'unknown', 'R6', missing ? msg('grant.noShareInCompleteSnapshot') : msg('fact.shareStateUnknown'), ids)
}

function grantsOption(grant, action) {
  const grantable = actions(grant.grantable)
  return grantable.includes(action) || grantable.includes('ALL')
}

function selectScope(ctx, grant, resource, matched) {
  const ids = [grant.id, resource.id, grant.filterId]
  const filter = ctx.filters.get(grant.filterId)
  if (grant.filterId && !filter) {
    return { ...matched, decision: every(matched.decision, result('unknown', 'R4', msg('grant.missingDataFilter'), ids)) }
  }
  if (filter && filter.tableId !== resource.id || filter && resource.type !== 'table' || grant.columns && !dataTypes.includes(resource.type)) {
    return { ...matched, decision: every(matched.decision, result('deny', 'R4', msg('grant.filterTargetMismatch'), ids)) }
  }
  const original = columnScope(grant.columns, resource, ids)
  const filtered = columnScope(filter?.columns, resource, ids)
  const columns = intersection(intersection(matched.columns, original.columns), filtered.columns)
  const partial = matched.partial || original.partial || filtered.partial
  const predicates = filter?.predicate ? [filter.predicate] : []
  const checks = [matched.decision, original.decision, filtered.decision]
  if (predicates.length) {
    const validation = validatePredicate(filter.predicate, resource, { mode: 'DCF' })
    if (validation.status !== 'allow') checks.push(validation)
  }
  if (partial && predicates.length) {
    const datashare = isDatashare(ctx, resource)
    const nested = resource.columns?.some(column => columns.includes(column.name) && (column.path ?? column.nestedPath)?.length > 1)
    if (datashare || nested) checks.push(result('deny', 'R4', msg('grant.cellFilterUnsupported'), ids))
  }
  const selection = [grant.columns, filter?.columns].find(item => item?.exclude) ?? grant.columns ?? filter?.columns
  return { ...matched, columns, predicates, predicateSources: predicates.map(() => filter.id), partial, selection, decision: every(...checks) }
}

function grantScope(ctx, grant, resource, action, consumerAccount, seen = new Set()) {
  const match = scopeMatch(ctx, grant.selector, resource, grant)
  if (!match) return null
  const ids = [grant.id, grant.upstreamId, resource.id]
  const raw = actions(grant.permissions)
  const legal = permissions[resource.type] ?? []
  let expanded = raw.filter(permission => legal.includes(permission) || catalogTypes.includes(resource.type) && catalogPermissions.includes(permission))
  if (raw.includes('ALL')) expanded.push(...legal, 'ALL')
  if (raw.includes('SUPER_USER')) {
    if (match.inheritedSuper) expanded = [...legal, 'ALL']
    else if (resource.type === 'catalog' && resource.defaultCatalog !== true) expanded.push('CREATE_DATABASE', 'DESCRIBE')
    else expanded = expanded.filter(permission => permission !== 'SUPER_USER')
  }
  if (match.inheritedSuper && !raw.includes('SUPER_USER')) return null
  let scope = action === 'SELECT' ? selectScope(ctx, grant, resource, match) : match
  if (grant.selector.type === 'tagPolicy' && scope.partial) {
    if (action === 'DESCRIBE' && expanded.some(permission => mutations.includes(permission))) expanded.push('DESCRIBE')
    expanded = expanded.filter(permission => !mutations.includes(permission) && permission !== 'ALL')
  }
  if (!expanded.includes(action)) return null
  const recipient = ctx.principals.get(grant.principalId)
  const issuer = ctx.principals.get(grant.grantorId)
  const active = result(grant.revoked || grant.effective === false || inactive(ctx, resource) ? 'deny' : 'allow', 'R1', msg('grant.checkGrantActive'), ids)
  const limited = grant.columns || grant.filterId
  const valid = limited && (grant.selector.type !== 'named' || raw.some(permission => permission !== 'SELECT'))
    ? result('deny', 'R4', msg('grant.filteredGrantOnlyNamedSelect'), ids) : known('allow')
  const shared = sharing(ctx, grant, resource, recipient, raw.includes('ALL') && resource.type === 'database' ? 'ALL' : action, false, consumerAccount)
  let decision = every(scope.decision, active, shared, valid)
  let share = grant.shareId && action !== 'DATA_LOCATION_ACCESS' ? every(match.decision, active, shared, valid) : undefined
  let associatedShareIds = share?.status === 'allow' && ctx.shares.has(grant.shareId) && !grant.upstreamId
    && grant.selector.type === 'named' && grant.selector.resourceId === resource.id ? [grant.shareId] : []
  let option = grantsOption(grant, action) || match.inheritedSuper || raw.includes('SUPER_USER') && ['CREATE_DATABASE', 'DESCRIBE'].includes(action)
  const recipientAccount = recipient?.account ?? (/^\d{12}$/.test(grant.principalId) ? grant.principalId : undefined)
  const direct = recipientAccount && recipientAccount !== resource.account && !aggregateTypes.includes(recipient?.type) && !/^\d{12}$/.test(grant.principalId) && !grant.upstreamId
  if (direct || grant.condition) option = false
  if (grant.upstreamId) {
    const upstream = ctx.grants.get(grant.upstreamId)
    if (!upstream) {
      const available = completeness(ctx, 'grants', resource) === 'complete'
      decision = every(decision, result(available ? 'deny' : 'unknown', 'R6', msg('grant.missingActiveUpstreamGrant'), ids))
    } else if (seen.has(grant.id)) {
      decision = every(decision, result('unknown', 'R6', msg('grant.upstreamGrantCycle'), ids, { kind: 'inputConflict' }))
    } else {
      const upper = grantScope(ctx, upstream, resource, action, consumerAccount, new Set([...seen, grant.id]))
      const parentRecipient = ctx.principals.get(upstream.principalId)
      const receivingAccount = recipientAccount ?? issuer?.account
      const member = receivingAccount && (!issuer || issuer.account === receivingAccount)
        && principalMatch(ctx, upstream, { ...issuer, account: receivingAccount, id: issuer?.id }, resource, {})
      const lineage = receivingAccount && member
        && (parentRecipient?.type !== 'account' || parentRecipient.account === receivingAccount)
      const delegated = upper && lineage && !aggregateTypes.includes(recipient?.type) && grant.principalId !== 'IAMAllowedPrincipals'
        ? every(member, upper.decision, upstream.effective === true && upper.option && !upper.selection?.exclude ? known('allow') : grantOptionDecision(upstream, upper, resource, action))
        : result(upper && !receivingAccount ? 'unknown' : 'deny', 'R6', msg('grant.upstreamGrantScopeMismatch'), ids)
      decision = every(decision, delegated)
      if (upper?.share) {
        share = every(share ?? known('allow'), match.decision, active, valid, upper.share, delegated)
        associatedShareIds = upper.associatedShareIds
      }
      if (upper && action === 'SELECT') {
        scope = {
          ...scope, columns: intersection(scope.columns, upper.columns), predicates: [...upper.predicates, ...scope.predicates],
          predicateSources: [...(upper.predicateSources ?? []), ...(scope.predicateSources ?? [])],
          partial: scope.partial || upper.partial,
        }
      }
    }
  }
  if (action === 'SELECT' && scope.partial && !scope.columns.length && scope.decision.status !== 'unknown') {
    decision = every(decision, result('deny', 'R4', msg('grant.noUpstreamColumnOverlap'), ids))
  }
  if (action === 'SELECT' && grant.upstreamId && scope.partial && scope.predicates.length && isDatashare(ctx, resource)) {
    decision = every(decision, result('deny', 'R4', msg('grant.datashareCombinedCellFilterUnsupported'), ids, { sources: [datashareSource] }))
  }
  return { ...scope, decision, option, grant, action, share, associatedShareIds, super: action === 'SELECT' && !scope.partial && !scope.predicates.length && (raw.includes('ALL') || match.inheritedSuper) }
}

function grantOptionDecision(grant, scope, resource, action) {
  const ids = [grant.id, resource.id, grant.filterId]
  if (!scope.option) return result('deny', 'R5', msg('grant.noGrantOption'), ids)
  if (action === 'SELECT' && scope.selection?.exclude) return result('deny', 'R5', msg('grant.excludedColumnGrantOption'), ids)
  if (action === 'SELECT' && scope.partial && grant.selector.type !== 'tagPolicy') {
    if (grant.columns?.exclude) return result('deny', 'R5', msg('grant.excludedColumnGrantOption'), ids)
    return result('unknown', 'R5', msg('grant.columnGrantOptionConflict'), ids, { kind: 'documentConflict', sources: includeConflict })
  }
  return result('allow', 'R5', msg('grant.grantOptionScope'), ids)
}

function issuedFirst(a, b) {
  if (a.effective === true && b.effective !== true) return true
  if (b.effective === true && a.effective !== true) return false
  const first = a.order ?? a.grantedAt
  const second = b.order ?? b.grantedAt
  if (first == null || second == null || first === second || typeof first !== typeof second) return undefined
  return first < second
}

function tablePermissionConflicts(ctx, resource, paths) {
  if (resource.type !== 'table') return
  const applicable = paths.filter(path => path.grant && path.decision.status !== 'deny')
  const recipient = path => ctx.principals.get(path.grant.principalId)?.id ?? path.grant.principalId
  const partialSelect = path => path.action === 'SELECT' && path.partial && path.grant.selector.type === 'named'
  const blocks = path => mutations.includes(path.action) || path.action === 'DESCRIBE' && !path.partial
  const groups = Map.groupBy(applicable, recipient)
  for (const [subject, options] of groups) {
    const selections = options.filter(partialSelect)
    const blockers = options.filter(blocks)
    for (const path of options) {
      const select = partialSelect(path)
      if (path.grant.effective === true || (!select && !blocks(path))) continue
      const conflicts = select ? blockers : selections
      let witness
      let status = 'unknown'
      for (const other of conflicts) {
        const first = issuedFirst(path.grant, other.grant)
        if (first === true) continue
        witness ??= other
        if (first === false && other.decision.status === 'allow') {
          witness = other
          status = 'deny'
          break
        }
      }
      if (witness) path.conflict = result(status, 'R4', msg('grant.tableColumnPermissionConflict'), [resource.id, subject, path.grant.id, witness.grant.id], {
        kind: status === 'unknown' ? 'inputConflict' : undefined,
      })
    }
  }
}

function creationLineage(ctx, resource) {
  const creator = ctx.principals.get(resource.creatorId ?? resource.createdBy)
  if (resource.type !== 'table' || !creator || creator.account === resource.account) return null
  const grant = ctx.grants.get(resource.creationGrantId)
  const database = ctx.resources.get(resource.parentId)
  const upper = ctx.grants.get(grant?.upstreamId)
  const recipient = ctx.principals.get(upper?.principalId)
  const ownerAccount = grant?.grantorId && ctx.principals.get(grant.grantorId)?.account
  const accountCreation = !!(grant && upper && database
    && grant.principalId === creator.id && (!ownerAccount || ownerAccount === creator.account)
    && (recipient?.type === 'account' && recipient.account === creator.account || upper.principalId === creator.account)
    && (actions(grant.permissions).includes('CREATE_TABLE') || actions(grant.permissions).includes('ALL'))
    && (actions(upper.permissions).includes('CREATE_TABLE') || actions(upper.permissions).includes('ALL'))
    && grantsOption(upper, 'CREATE_TABLE') && scopeMatch(ctx, grant.selector, database, grant)
    && scopeMatch(ctx, upper.selector, database, upper) && grant.effective !== false && upper.effective !== false)
  return { creator, grant, upper, accountCreation }
}

function resourceRegistration(ctx, resource) {
  if (!ctx.registrations.has(resource.id)) ctx.registrations.set(resource.id, registrationFor(ctx.snapshot, resource, ctx.resources, ctx.locations))
  return ctx.registrations.get(resource.id)
}

function compatibility(ctx, resource, grants) {
  if (ctx.compatibility.has(resource.id)) return ctx.compatibility.get(resource.id)
  const decision = compatibilityFor(ctx, resource, grants)
  ctx.compatibility.set(resource.id, decision)
  return decision
}

function compatibilityFor(ctx, resource, grants) {
  const datashareTable = resource.type === 'table' && isDatashare(ctx, resource)
  const records = grants.filter(grant => grant.principalId === 'IAMAllowedPrincipals' && !grant.revoked && grant.effective !== false
    && (datashareTable || actions(grant.permissions).includes('ALL')) && scopeMatch(ctx, grant.selector, resource, grant))
  if (datashareTable) {
    return result('deny', 'R7', msg('grant.datashareIamAllowedPrincipalsDisabled'), [resource.id, ...records.map(grant => grant.id)], {
      kind: records.length || resource.iamAllowedPrincipals === true ? 'inputConflict' : undefined,
      sources: [datashareSource],
    })
  }
  if (typeof resource.iamAllowedPrincipals === 'boolean') return known(resource.iamAllowedPrincipals ? 'allow' : 'deny')
  return records.length
    ? result('allow', 'R7', msg('grant.iamAllowedPrincipalsFound'), records.map(grant => grant.id))
    : result(completeness(ctx, 'grants', resource) === 'complete' ? 'deny' : 'unknown', 'R7', msg('grant.iamAllowedPrincipalsUnverified'), [resource.id])
}

function hybridFor(ctx, resource, principal, query, grants) {
  const registration = resourceRegistration(ctx, resource)
  const iamAllowed = compatibility(ctx, resource, grants)
  const optIns = ctx.snapshot.optIns ?? []
  const opts = optIns.map(opt => {
    const scope = scopeMatch(ctx, opt.selector, resource, opt)
    if (opt.effective === false || opt.revoked || !scope) return null
    const ids = [opt.id, principal.id, resource.id]
    const identity = principalMatch(ctx, opt, principal, resource, query, true)
    if (!identity) return null
    const eligible = ctx.principals.get(opt.principalId)
    const accountOptIn = eligible?.type === 'account' || /^\d{12}$/.test(opt.principalId)
    if (accountOptIn && principal.admin !== 'full' && principal.type !== 'account') return null
    if (opt.account && opt.account !== principal.account && opt.account !== resource.account) return null
    if (resource.account !== principal.account && opt.selector.type === 'allTables' && opt.account !== principal.account) {
      const hasDatabaseOptIn = optIns.some(candidate => candidate.effective !== false && !candidate.revoked
        && candidate.account === opt.account && candidate.principalId === opt.principalId
        && candidate.selector?.type === 'named' && candidate.selector.resourceId === resource.parentId)
      if (!hasDatabaseOptIn) return result(completeness(ctx, 'optIns', resource) === 'complete' ? 'deny' : 'unknown', 'R7', msg('grant.crossAccountWildcardDatabaseOptIn'), ids)
    }
    return every(scope.decision, identity, conditionMatch(opt.condition, principal, query, 'R7', ids), result('allow', 'R7', msg('grant.optInMatched'), ids))
  }).filter(Boolean)
  const project = lookupRequestAttribute(principal, query.context, 'AmazonDataZoneProject')
  if (iamTypes.includes(principal.type) && project.status === 'available' && typeof project.value === 'string') {
    opts.push(result('allow', 'R7', msg('grant.dataZoneProjectOptIn'), [principal.id, resource.id], { sources: [{ url: docs + 'abac-considerations.html' }] }))
  }
  const defaultOptIn = result(completeness(ctx, 'optIns', resource) === 'complete' ? 'deny' : 'unknown', 'R7', msg('grant.noOptIn'), [principal.id, resource.id])
  const opted = any(opts.length ? [...opts, defaultOptIn] : [defaultOptIn])
  let metadata = iamAllowed.status === 'deny' || opted.status === 'allow' ? 'lf'
    : iamAllowed.status === 'allow' && opted.status === 'deny' ? 'iam' : 'unknown'
  let storage = registration.mode === 'unregistered' ? 'iam' : registration.mode === 'lf' ? 'lf' : 'unknown'
  const registrationEvidence = [...registration.evidence]
  if (registration.mode === 'hybrid') {
    storage = opted.status === 'allow' ? 'lf' : opted.status === 'deny' ? 'iam' : 'unknown'
  } else if (registration.mode === 'lf' && iamAllowed.status === 'allow' && opted.status !== 'allow') {
    metadata = 'unknown'
    storage = 'unknown'
    registrationEvidence.push(...result('unknown', 'R7', msg('grant.iamAllowedPrincipalsRegistrationConflict'), [resource.id], { kind: 'inputConflict' }).evidence)
  }
  if (registration.conflict && iamAllowed.status === 'allow' && opted.status !== 'allow') metadata = 'unknown'
  return { metadata, storage, evidence: [...iamAllowed.evidence, ...opted.evidence, ...registrationEvidence] }
}

function pathsFor(ctx, resource, principal, query, allGrants) {
  const present = !inactive(ctx, resource)
  const outcomes = []
  const use = (action, decision, grantable, extra) => outcomes.push({
    action, decision, grantable, columns: (resource.columns ?? []).map(column => column.name), predicates: [], ...extra,
  })
  if (!present) return outcomes
  for (const grant of allGrants) {
    if (grant.principalId === 'IAMAllowedPrincipals') continue
    if (grant.region && grant.region !== resource.region || grant.account && !grant.upstreamId && grant.account !== resource.account) continue
    if (grant.condition && grant.selector?.type === 'tagPolicy') continue
    const identity = principalMatch(ctx, grant, principal, resource, query, true)
    if (!identity) continue
    if (resource.type === 'database' && grant.selector?.type === 'allTables' && grant.selector.databaseId === resource.id
      && actsOnTables(grant) && resource.account === principal.account && iamTypes.includes(principal.type)
      && !grant.condition && !grant.upstreamId && !grant.revoked && grant.effective !== false) {
      use('DESCRIBE', every(identity, result('allow', 'R3', msg('grant.allTablesDatabaseDescribe'), [grant.id, resource.id], {
        sources: [{ url: docs + 'granting-catalog-permissions.html' }],
      })), known('deny'), { implicit: true })
    }
    if (!scopeMatch(ctx, grant.selector, resource, grant)) continue
    const bound = conditionMatch(grant.condition, principal, query, 'R2', [grant.id, principal.id])
    const type = resource.type
    const checks = [...(permissions[type] ?? []), 'ALL', ...(catalogTypes.includes(type) ? catalogPermissions : [])]
    for (const action of checks) {
      const scope = grantScope(ctx, grant, resource, action, principal.account)
      if (!scope) continue
      const decision = every(scope.decision, identity, bound)
      const share = scope.share && every(scope.share, identity, bound)
      // AWS: an EXECUTE grant to the consumer account alone is not sufficient, so neither is one to its organization. It does not mention an administrator as the runtime role.
      const adminAlone = action === 'EXECUTE' && principal.admin === 'full' && principal.account !== resource.account
        && (aggregateTypes.includes(ctx.principals.get(grant.principalId)?.type) || /^\d{12}$/.test(grant.principalId))
      outcomes.push({
        ...scope, share, grantable: every(decision, grantOptionDecision(grant, scope, resource, action)),
        decision: adminAlone ? every(decision, result('unknown', 'R6', msg('grant.emrUdfPathUnverified'), [grant.id, resource.id, principal.id], { sources: udfSources })) : decision,
      })
    }
  }
  tablePermissionConflicts(ctx, resource, outcomes)
  for (const path of outcomes) {
    if (!path.conflict) continue
    path.decision = every(path.decision, path.conflict)
    path.grantable = every(path.grantable, path.conflict)
    if (path.share) path.share = every(path.share, path.conflict)
  }
  const filterPaths = outcomes.filter(path => path.action === 'SELECT' && path.grant?.filterId && path.decision.status !== 'deny')
  const filtersPerPrincipal = new Map()
  for (const path of filterPaths) {
    const id = path.grant.principalId
    const list = filtersPerPrincipal.get(id) ?? []
    list.push(path)
    filtersPerPrincipal.set(id, list)
  }
  for (const paths of filtersPerPrincipal.values()) {
    if (new Set(paths.map(path => path.grant.filterId)).size <= 100) continue
    const invalid = result('unknown', 'R4', msg('grant.tooManyEffectiveDataFilters'), [resource.id, ...paths.map(path => path.grant.id)], { kind: 'inputConflict' })
    for (const path of paths) {
      path.decision = every(path.decision, invalid)
      path.grantable = every(path.grantable, invalid)
    }
  }
  const local = resource.account === principal.account
  const admin = ['full', 'readOnly'].includes(principal.admin)
  const full = principal.admin === 'full'
  const lineage = creationLineage(ctx, resource)
  const creator = resource.creatorId === principal.id || resource.createdBy === principal.id
    || principal.roleId && resource.creatorId === principal.roleId
  const consumerAdmin = lineage && full && lineage.creator.account === principal.account
  const ids = [resource.id, principal.id, lineage?.grant?.id, lineage?.upper?.id]
  const creatorRights = creator || consumerAdmin && lineage.accountCreation
  const implicit = (action, status, descriptor, options = {}) => {
    const using = result(status, 'R3', descriptor, ids, options)
    use(action, using, creatorRights ? using : known('deny'), { implicit: true, super: action === 'SELECT' && status === 'allow', localOnly: !!lineage })
  }
  if (creatorRights || consumerAdmin && !lineage.accountCreation) {
    const status = creatorRights ? 'allow' : 'unknown'
    for (const action of [...(permissions[resource.type] ?? []), 'ALL']) {
      implicit(action, status, creator ? msg('grant.creatorImplicitPermissions')
        : lineage.accountCreation ? msg('grant.recipientAdminCreateTablePermissions') : msg('grant.recipientAdminCreationUnverified'), {
        sources: [{ url: docs + 'lf-permissions-reference.html#perms-create-table' }],
      })
    }
  }
  if (local && admin && (permissions[resource.type] ?? []).includes('DESCRIBE')) {
    const database = resource.type === 'database' ? resource : ancestors(ctx, resource).find(parent => parent.type === 'database')
    const createdAt = database?.createdAt
    const appointedAt = principal.appointedAt
    if (database && !creator && full && (!createdAt || !appointedAt)) {
      implicit('DESCRIBE', 'unknown', msg('grant.adminTimingMissing'))
    } else if (database && !creator && full && appointedAt > createdAt) {
      implicit('DESCRIBE', 'unknown', msg('grant.lateAdminDescribeConflict'), { kind: 'documentConflict', sources: adminConflict })
    } else {
      implicit('DESCRIBE', 'allow', msg('grant.adminMetadataAccess'))
    }
  }
  if (local && full) {
    if (catalogTypes.includes(resource.type)) implicit('CREATE_DATABASE', 'allow', msg('grant.adminCreateDatabase'))
    if (resource.type === 'location') implicit('DATA_LOCATION_ACCESS', 'allow', msg('grant.adminRegisteredLocations'))
    for (const action of [...(permissions[resource.type] ?? []), ...(catalogTypes.includes(resource.type) ? catalogPermissions : []), 'ALL']) {
      use(action, known('deny'), result('allow', 'R3', msg('grant.adminManagedGrant'), ids), { management: true, localOnly: !!lineage })
    }
  }
  if (consumerAdmin && !lineage.accountCreation) {
    for (const action of [...(permissions[resource.type] ?? []), 'ALL']) {
      use(action, known('deny'), result('unknown', 'R3', msg('grant.recipientAdminRegrantUnverified'), ids), { management: true, localOnly: true })
    }
  }
  return outcomes
}

function actsOnTables(grant) {
  return actions(grant.permissions).some(action => action === 'ALL' || permissions.table.includes(action))
}

function metadataPaths(ctx, entries, principal) {
  const localIam = entry => iamTypes.includes(principal.type) && entry.resource.account === principal.account
  for (const entry of entries.values()) {
    const resource = entry.resource
    const candidates = entry.paths.filter(path => path.grant && !path.grant.condition && path.action !== 'DESCRIBE' && path.decision.status !== 'deny')
    const add = (target, path, descriptor, full = false) => {
      if (!target || inactive(ctx, target.resource)) return
      const derived = every(path.decision, result('allow', 'R3', descriptor, [path.grant?.id, resource.id, target.resource.id], {
        sources: [{ url: docs + 'granting-catalog-permissions.html' }],
      }))
      target.derived.push({ ...path, decision: derived, columns: full ? (target.resource.columns ?? []).map(column => column.name) : path.columns })
    }
    const parent = entries.get(resource.parentId)
    const catalog = entries.get(catalogId(ctx, resource))
    for (const path of candidates) {
      if (localIam(entry) && ['table', 'view', 'database', 'tableLink', 'databaseLink', 'udf', 'catalogLink'].includes(resource.type)) {
        add(entry, path, msg('grant.objectDescribeFromPermission'), path.action !== 'SELECT')
      }
      if (localIam(entry) && ['table', 'view', 'tableLink'].includes(resource.type)
        && (['named', 'allTables'].includes(path.grant.selector.type) || path.partial === false && path.grant.selector.type === 'tagPolicy')) {
        add(parent, path, msg('grant.databaseVisibilityFromTablePermission'), true)
      }
      if (localIam(entry) && resource.type === 'database') {
        add(catalog, path, msg('grant.catalogDescribeFromDatabasePermission'), true)
      }
      if (resource.type === 'lfTag' && path.action === 'ASSOCIATE' || resource.type === 'lfTagExpression' && path.action === 'GRANT_WITH_LF_TAG_EXPRESSION') {
        add(entry, path, msg('grant.tagManagementImpliesDescribe'), true)
      }
    }
    for (const path of entry.paths.filter(path => path.action === 'DESCRIBE' && path.decision.status !== 'deny' && path.grant && !path.grant.condition)) {
      if (localIam(entry) && resource.type === 'database') add(catalog, path, msg('grant.catalogDescribeFromDatabaseDescribe'), true)
      if (localIam(entry) && ['table', 'view', 'tableLink'].includes(resource.type) && ['named', 'allTables'].includes(path.grant.selector.type)) {
        add(parent, path, msg('grant.databaseVisibilityFromTableDescribe'), true)
      }
    }
  }
}

export function permission(entry, action, grantable = false) {
  const name = actions([action])[0]
  const outcome = entry?.permissions?.[name]
  return (grantable ? outcome?.grantable : outcome) ?? entry?.missing ?? known('unknown')
}

function shareForEntry(ctx, entry) {
  const { resource, principal, paths } = entry
  if (resource.account === principal.account) return known('notApplicable')
  if (inactive(ctx, resource)) return entry.missing
  const relevant = [
    ...(ctx.sharedResources.get(resource.id) ?? []),
    ...(ctx.unscopedShares.get(principal.account) ?? []),
  ].filter(share => {
    const consumer = share.consumerAccount ?? share.recipientAccount
    return (!consumer || consumer === principal.account) && (!share.producerAccount || share.producerAccount === resource.account)
  })
  const proofs = paths.filter(path => path.share)
  const associatedShareIds = unique(proofs.filter(path => path.share.status === 'allow').flatMap(path => path.associatedShareIds))
  const complete = completeness(ctx, 'shares', resource) === 'complete'
  const fallback = result(complete ? 'deny' : 'unknown', 'R6', msg('grant.noResourceShare'), [resource.id, principal.id])
  const decision = every(resourceShareChecks(ctx, resource), any([...proofs.map(path => path.share),
    ...relevant.map(share => evaluateShare(share, resource, principal.account, { associated: associatedShareIds.includes(share.id) }))], fallback))
  return { ...decision, associatedShareIds }
}

function optionScopes(entry, action, matching) {
  const { resource, principal } = entry
  const scopes = matching.filter(path => ['allow', 'unknown'].includes(path.grantable.status)).map(path => {
    const localOnly = path.localOnly || principal.account !== resource.account || crossAccountGrantUnsupported(resource, action, path.grant)
    const recipientScope = { type: localOnly ? 'sameAccount' : 'localOrEligibleExternal', account: principal.account }
    const iamPrerequisites = [{ action: 'lakeformation:GrantPermissions', status: 'unknown' }]
    if (!localOnly && !['location', 'udf'].includes(resource.type)) iamPrerequisites.push({ action: 'ram:CreateResourceShare', status: 'unknown', when: 'externalRam' })
    return {
      ...path.grantable, ...(action === 'SELECT' ? { columns: path.columns } : {}), predicates: path.predicates,
      recipientScope, iamPrerequisites,
    }
  })
  const allowedColumns = new Set(scopes.filter(scope => scope.status === 'allow').flatMap(scope => scope.columns ?? []))
  return {
    scopes,
    ...(action === 'SELECT' ? { columns: (resource.columns ?? []).map(column => column.name).filter(name => allowedColumns.has(name)) } : {}),
  }
}

function finishEntry(ctx, entry) {
  const { resource, paths, derived, missing } = entry
  const permissionNames = unique([...Object.keys(entry.permissions), ...paths.map(path => path.action), ...derived.map(() => 'DESCRIBE')])
  for (const action of permissionNames) {
    const matching = paths.filter(path => path.action === action)
    const decisions = matching.map(path => path.decision)
    if (action === 'DESCRIBE') decisions.push(...derived.map(path => path.decision))
    entry.permissions[action] = {
      ...any([...decisions, missing]),
      grantable: { ...any([...matching.map(path => path.grantable), missing]), ...optionScopes(entry, action, matching) },
    }
  }
  entry.select = paths.filter(path => path.action === 'SELECT' && !path.management).map(path => ({
    columns: path.columns, predicates: path.predicates, predicateSources: path.predicateSources, partial: path.partial ?? false, super: path.super ?? false,
    crossAccount: entry.principal.account !== resource.account, grantable: path.grantable, ...path.decision,
  }))
  const data = paths.filter(path => path.action === 'SELECT' && !path.management)
  const describe = [...paths.filter(path => path.action === 'DESCRIBE' && !path.management), ...derived]
  const metadata = any([...describe, ...data].map(path => path.decision).concat(missing))
  const columns = (resource.columns ?? []).map(column => column.name)
  const visible = new Set([...describe, ...data].filter(path => path.decision.status === 'allow').flatMap(path => path.columns))
  const selectable = new Set(entry.select.filter(path => path.status === 'allow').flatMap(path => path.columns))
  const allColumns = Array.isArray(resource.columns) && columns.every(column => selectable.has(column))
  const parameters = Object.fromEntries(Object.entries(resource.parameters ?? {}).filter(([key]) => allColumns || !key.startsWith('spark.sql.sources.schema')))
  if (columns.length && metadata.status === 'allow' && Object.keys(parameters).length !== Object.keys(resource.parameters ?? {}).length) {
    metadata.evidence.push(...result('allow', 'R3', msg('grant.partialSelectMetadata'), [resource.id], {
      sources: [{ url: docs + 'limitations.html' }],
    }).evidence)
  }
  entry.metadata = { ...metadata, columns: columns.filter(column => visible.has(column)), parameters: metadata.status === 'allow' ? parameters : {} }
  entry.share = shareForEntry(ctx, entry)
}

export function buildGrants(snapshot, principal, query = {}) {
  const ctx = contextFor(snapshot)
  if (typeof principal === 'string') principal = ctx.principals.get(principal)
  if (!principal) return new Map()
  includePrincipal(ctx.principals, principal)
  const grants = [...ctx.grants.values()]
  for (const udf of ctx.resources.values()) {
    if (udf.type !== 'udf' || udf.governanceMode !== 'LAKE_FORMATION' || inactive(ctx, udf) || udf.defaultSelect !== true) continue
    const subject = udf.principalId ?? udf.arn
    const catalog = catalogId(ctx, udf)
    if (subject && catalog) {
      grants.push({ id: udf.id + ':creation-default', principalId: subject, selector: { type: 'anyTable', catalogId: catalog }, permissions: ['SELECT'] })
    }
  }
  const entries = new Map()
  for (const resource of ctx.resources.values()) {
    const deleted = inactive(ctx, resource)
    const complete = completeness(ctx, 'grants', resource) === 'complete'
    const missing = result(deleted || complete ? 'deny' : 'unknown', 'R1', deleted ? msg('grant.deletedGlueObject')
      : complete ? msg('grant.noPermissionInCompleteSnapshot') : msg('grant.incompleteGrantCollection'), [principal.id, resource.id, deleted?.id], { kind: complete || deleted ? undefined : 'missingEvidence' })
    entries.set(resource.id, {
      resource, principal, catalogId: catalogId(ctx, resource), missing, permissions: Object.create(null), select: [], derived: [], ...tagsFor(ctx, resource),
      paths: pathsFor(ctx, resource, principal, query, grants), hybrid: hybridFor(ctx, resource, principal, query, grants),
    })
  }
  metadataPaths(ctx, entries, principal)
  for (const entry of entries.values()) finishEntry(ctx, entry)
  return entries
}

function compareExpressions(source, proposal, allowSubset) {
  if (!isTagExpression(source) || !isTagExpression(proposal)) return false
  const original = normalizeTags(source)
  const requested = normalizeTags(proposal)
  const keys = Object.keys(requested)
  if (!keys.length || !allowSubset && keys.length !== Object.keys(original).length) return false
  return keys.every(key => Object.hasOwn(original, key)
    && (allowSubset || requested[key].length === original[key].length)
    && requested[key].every(value => original[key].includes(value)))
}

function sourceScopeSharing(ctx, source, anchor, recipient, action, actor) {
  if (actor.account === anchor.account) return known('allow')
  const matched = [...ctx.resources.values()].filter(resource => !inactive(ctx, resource) && scopeMatch(ctx, source.selector, resource, source)?.decision.status === 'allow')
  return any(matched.map(resource => sharing(ctx, source, resource, recipient, action, false, actor.account)),
    result('unknown', 'R6', msg('grant.wildcardShareScopeUnverified'), [source.id, anchor.id]))
}

function proposalAuth(ctx, actor, recipient, grant, action, anchor, entries, query) {
  const ids = [grant.id, actor.id, recipient.id, anchor?.id]
  const complete = completeness(ctx, 'grants', anchor) === 'complete'
  const absent = result(complete ? 'deny' : 'unknown', 'R5', msg('grant.regrantScopeNotCovered'), ids)
  const local = actor.account === anchor?.account
  const aggregate = aggregateTypes.includes(recipient.type) || ['IAMAllowedPrincipals', 'ALLIAMPrincipals'].includes(recipient.id)
  if (!local && (recipient.account !== actor.account || aggregate)) {
    return result('deny', 'R6', msg('grant.regrantWithinRecipientAccount'), ids)
  }
  if (anchor && actor.admin === 'full' && local) {
    if (creationLineage(ctx, anchor) && (recipient.account !== actor.account || aggregate)) {
      return result('deny', 'R6', msg('grant.sharedDbCreatedTableSameAccountRegrant'), ids)
    }
    return result('allow', 'R5', msg('grant.adminMayProposeGrant'), ids)
  }

  const selector = grant.selector
  const sourceGrants = [...ctx.grants.values()].filter(source => source.effective !== false && !source.revoked && grantsOption(source, action))
  if (selector.type === 'tagPolicy') {
    const expression = expressionFor(ctx, selector)
    if (!expression) return result('unknown', 'R2', msg('grant.missingProposedTagExpression'), ids)
    const matches = []
    let hasCompleteSource = false
    for (const source of sourceGrants) {
      if (source.selector?.type !== 'tagPolicy' || grant.upstreamId && source.id !== grant.upstreamId) continue
      if ((selector.resourceType ?? 'table') !== (source.selector.resourceType ?? 'table')) continue
      if (source.selector.catalogId && source.selector.catalogId !== selector.catalogId) continue
      const identity = principalMatch(ctx, source, actor, anchor, query, true)
      if (!identity) continue
      const upstreamRecipient = ctx.principals.get(source.principalId)
      const isConsumer = !local && actor.admin === 'full' && (aggregateTypes.includes(upstreamRecipient?.type) || /^\d{12}$/.test(source.principalId))
      if (!local && !isConsumer) continue
      const original = expressionFor(ctx, source.selector)
      if (!original) {
        matches.push(result('unknown', 'R5', msg('grant.missingUpstreamTagExpression'), [...ids, source.id]))
        continue
      }
      if (!compareExpressions(original, expression, isConsumer)) continue
      const checks = [identity, sourceScopeSharing(ctx, source, anchor, upstreamRecipient, action, actor)]
      if (!isConsumer) {
        const expressionId = selector.expressionId ?? source.selector.expressionId ?? [...ctx.expressions.values()]
          .find(item => compareExpressions(savedExpression(item), expression, false))?.id
        checks.push(expressionId ? permission(entries.get(expressionId), 'GRANT_WITH_LF_TAG_EXPRESSION')
          : result(complete ? 'deny' : 'unknown', 'R5', msg('grant.tagExpressionOptionUnverified'), [...ids, source.id]))
      }
      if (isConsumer) {
        checks.push(result('allow', 'R6', msg('grant.consumerTagExpressionSubset'), [...ids, source.id], {
          sources: [{ url: docs + 'regranting-shared-resources.html' }],
        }))
      }
      hasCompleteSource ||= checks.every(check => check.status !== 'unknown')
      matches.push(every(...checks))
    }
    return any([...matches, hasCompleteSource ? known('deny') : absent])
  }

  if (selector.type !== 'named') {
    const matches = []
    for (const source of sourceGrants) {
      const scope = source.selector
      const covers = scope?.type === selector.type && scope.databaseId === selector.databaseId && scope.catalogId === selector.catalogId
      if (!covers || source.condition || source.columns || source.filterId) continue
      const identity = principalMatch(ctx, source, actor, anchor, query, true)
      if (!identity) continue
      matches.push(every(identity, sourceScopeSharing(ctx, source, anchor, ctx.principals.get(source.principalId), action, actor), result('allow', 'R5', msg('grant.wildcardRegrantCoversProposal'), [...ids, source.id])))
    }
    return any([...matches, absent])
  }

  if (!anchor || inactive(ctx, anchor)) return result('deny', 'R5', msg('grant.proposedGrantTargetDeleted'), ids)
  const entry = entries.get(anchor.id)
  if (!entry) return absent
  let paths = entry.paths.filter(path => path.action === action && (!grant.upstreamId || path.grant?.id === grant.upstreamId))
  if (actor.account !== recipient.account || aggregate) paths = paths.filter(path => !path.localOnly)
  if (action !== 'SELECT') return any([...paths.map(path => path.grantable), absent])
  const candidate = selectScope(ctx, grant, anchor, { decision: known('allow'), columns: (anchor.columns ?? []).map(column => column.name), predicates: [], partial: false })
  const canClip = actor.admin === 'full' && !local
  const select = paths.filter(path => path.management || !path.predicates.length || canClip && path.grant && !path.grant.upstreamId && principalMatch(ctx, path.grant, actor, anchor, query, true))
  if (canClip) return any([...select.filter(path => !path.partial || intersection(path.columns, candidate.columns).length || candidate.columns.length === 0)
    .map(path => path.grant?.effective === true && path.option ? path.decision : path.grantable), absent])
  if (!candidate.partial || candidate.predicates.length) {
    return any([...select.filter(path => path.management || !path.partial).map(path => path.grantable), absent])
  }
  return every(...candidate.columns.map(column => any([...select.filter(path => path.management || path.columns.includes(column)).map(path => path.grantable), absent])))
}

function shareVersion(ctx, resource, recipient, grant, action, operation) {
  const ids = [grant.id, resource.id, recipient.id]
  const producerAccount = ctx.snapshot.accounts?.find(account => account.id === resource.account)
  const consumerAccount = ctx.snapshot.accounts?.find(account => account.id === recipient.account)
  const producer = Number(operation.producerVersion ?? producerAccount?.crossAccountVersion ?? resource.crossAccountVersion)
  const consumer = Number(operation.consumerVersion ?? consumerAccount?.crossAccountVersion)
  const tagged = grant.selector.type === 'tagPolicy'
  const organization = ['organization', 'ou'].includes(recipient.type)
  const direct = !aggregateTypes.includes(recipient.type)
  if (action === 'DATA_LOCATION_ACCESS' || resource.type === 'udf') return known('allow')
  const resourceLineage = [resource, ...ancestors(ctx, resource)]
  const modern = resourceLineage.some(item => item.federation || resourceRegistration(ctx, item).mode === 'hybrid')
  const v3 = direct || tagged && organization
  const needsVersion = modern || v3 || tagged
  const deny = modern && producer < 4 || v3 && producer < 3 || tagged && producer < 3 && consumer >= 3
  const unknown = needsVersion && !Number.isFinite(producer) || tagged && producer < 3 && !Number.isFinite(consumer)
  const status = deny ? 'deny' : unknown ? 'unknown' : 'allow'
  return result(status, 'R6', msg('grant.checkShareVersions'), ids, { sources: [{ url: docs + 'optimize-ram.html' }] })
}

function validateProposal(ctx, grant, recipient, resource, targets) {
  const ids = [grant.id, recipient.id, resource.id]
  const requested = actions(grant.permissions)
  const grantable = actions(grant.grantable)
  const type = grant.selector.type === 'named' ? resource.type : grant.selector.resourceType ?? 'table'
  const allowed = [...(permissions[type] ?? []), 'ALL', ...(catalogTypes.includes(type) ? catalogPermissions : [])]
  const checks = []
  const append = (status, rule, descriptor, details) => checks.push(result(status, rule, descriptor, ids, details))
  if (recipient.id === 'IAMAllowedPrincipals' && (targets.some(target => target.type === 'table' && isDatashare(ctx, target))
    || grant.selector.type === 'allTables' && isDatashare(ctx, resource))) {
    append('deny', 'R7', msg('grant.proposedDatashareIamAllowedPrincipals'), { sources: [datashareSource] })
  }
  if (requested.some(action => !allowed.includes(action)) || grantable.some(action => !requested.includes(action) && !requested.includes('ALL'))) {
    append('deny', 'R1', msg('grant.invalidProposedPermission'))
  }
  if (requested.includes('SUPER_USER') && (resource.defaultCatalog === true || type !== 'catalog' || recipient.account !== resource.account || aggregateTypes.includes(recipient.type))) {
    append('deny', 'R1', msg('grant.superUserCatalogOnly'))
  }
  if (grant.condition && (grantable.length || grant.selector.type === 'tagPolicy' || recipient.type === 'identityCenter')) {
    append('deny', 'R5', msg('grant.proposedAbacUnsupported'))
  }
  if (grant.selector.type === 'tagPolicy' && !expressionFor(ctx, grant.selector)) {
    append('unknown', 'R2', msg('grant.invalidProposedTagExpression'))
  }
  if ((grant.columns || grant.filterId) && (grant.selector.type !== 'named' || requested.some(action => action !== 'SELECT'))) {
    append('deny', 'R4', msg('grant.filteredGrantOnlyNamedSelect'))
  }
  if (recipient.type === 'udf' && (grant.columns || grant.filterId || requested.some(action => action !== 'SELECT'))) {
    append('deny', 'R5', msg('grant.udfPrincipalFullSelectOnly'))
  }
  const filter = ctx.filters.get(grant.filterId)
  if (grant.filterId && !filter) append('unknown', 'R4', msg('grant.missingProposedGrantFilter'))
  if (grantable.includes('SELECT')) {
    if (grant.columns?.exclude || filter?.columns?.exclude) append('deny', 'R5', msg('grant.excludedColumnGrantOption'))
    else if (grant.columns?.include || filter?.columns?.include) append('unknown', 'R5', msg('grant.columnGrantOptionConflict'), { kind: 'documentConflict', sources: includeConflict })
  }
  const tableCandidates = targets.filter(target => target.type === 'table')
  if (requested.some(action => ['SELECT', 'DESCRIBE', 'ALL', ...mutations].includes(action)) && tableCandidates.length) {
    const recipientEntries = buildGrants(ctx.snapshot, recipient)
    for (const table of tableCandidates) {
      const scope = scopeMatch(ctx, grant.selector, table, grant)
      const scoped = selectScope(ctx, grant, table, scope)
      checks.push(scoped.decision)
      const paths = recipientEntries.get(table.id).paths
      const proposesPartial = grant.selector.type === 'named' && requested.includes('SELECT') && scoped.partial
      const proposesBlocker = !scoped.partial && requested.some(action => ['ALL', 'DESCRIBE', ...mutations].includes(action))
      const conflict = paths.filter(path => !path.management && (proposesPartial
        ? mutations.includes(path.action) || path.action === 'DESCRIBE' && !path.partial
        : proposesBlocker && path.grant?.selector.type === 'named' && path.action === 'SELECT' && path.partial))
      if (conflict.length) {
        const active = any(conflict.map(path => path.decision))
        if (active.status !== 'deny') append(active.status === 'allow' ? 'deny' : 'unknown', 'R4', msg('grant.proposedTableColumnConflict'))
      }
      if (grant.filterId) {
        const used = new Set(paths.filter(path => path.action === 'SELECT' && path.grant?.principalId === recipient.id && path.grant.filterId
          && path.decision.status === 'allow').map(path => path.grant.filterId))
        if (!used.has(grant.filterId) && used.size >= 100) append('deny', 'R4', msg('grant.dataFilterLimit'))
      }
    }
  } else if (grant.filterId && resource.type !== 'table') {
    append('deny', 'R4', msg('grant.dataFilterRequiresTable'))
  }
  return every(...checks)
}

export function evaluateGrant(snapshot, principal, operation, entries, query = {}) {
  const ctx = contextFor(snapshot)
  const input = operation?.grant ?? operation?.proposedGrant ?? operation
  const grant = input && {
    ...input,
    principalId: input.recipientId ?? input.principalId,
    grantorId: principal.id,
    selector: input.selector ?? (input.targetId ? { type: 'named', resourceId: input.targetId } : undefined),
  }
  if (!grant?.selector || !grant.principalId || !actions(grant.permissions).length) {
    return result('unknown', 'R5', msg('grant.proposalMissingInputs'))
  }
  includePrincipal(ctx.principals, principal)
  const selector = grant.selector
  const recipient = ctx.principals.get(grant.principalId) ?? (/^\d{12}$/.test(grant.principalId) ? { id: grant.principalId, account: grant.principalId, type: 'account' }
    : ['ALLPrincipals', 'ALLIAMPrincipals', 'IAMAllowedPrincipals'].includes(grant.principalId) ? { id: grant.principalId, account: principal.account, type: 'virtual' } : null)
  if (!recipient) return result('unknown', 'R5', msg('grant.recipientIdentityUnverified'), [grant.id, grant.principalId])
  const definition = ctx.expressions.get(selector.expressionId)
  const anchor = ctx.resources.get(selector.resourceId ?? selector.databaseId ?? selector.catalogId
    ?? catalogIdFor(definition, ctx.resources))
  if (!anchor) return result('unknown', 'R5', msg('grant.proposalScopeUnresolved'), [grant.id, selector.resourceId, selector.databaseId, selector.catalogId])
  const targets = selector.type === 'named' ? [anchor] : [...ctx.resources.values()].filter(resource => scopeMatch(ctx, selector, resource, grant))
  const checkTarget = selector.type === 'named' ? anchor
    : targets.find(target => [target, ...ancestors(ctx, target)].some(item => item.federation || resourceRegistration(ctx, item).mode === 'hybrid'))
      ?? { ...anchor, type: selector.resourceType ?? 'table' }
  const targetActions = actions(grant.permissions)
  const downstream = principal.account !== anchor.account && recipient.account === principal.account
  const checks = [validateProposal(ctx, grant, recipient, anchor, targets)]
  for (const action of targetActions) {
    if (!downstream || action === 'DATA_LOCATION_ACCESS' && grant.upstreamId) {
      checks.push(sharing(ctx, grant, checkTarget, recipient, action, true, principal.account))
    } else if (checkTarget.type === 'udf') checks.push(udfTransport(ctx, grant, checkTarget))
    if (!downstream && (recipient.account !== anchor.account || ['ou', 'organization'].includes(recipient.type))) {
      checks.push(shareVersion(ctx, checkTarget, recipient, grant, action, operation))
    }
    checks.push(proposalAuth(ctx, principal, recipient, grant, action, anchor, entries ?? buildGrants(snapshot, principal, query), query))
  }
  if (!checks.some(check => check.status === 'deny')) {
    checks.push(result('allow', 'R5', msg('grant.proposalEligibilityEvaluated'), [grant.id, anchor.id]))
  }
  return every(...checks)
}
