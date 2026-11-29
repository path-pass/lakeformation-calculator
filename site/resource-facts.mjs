import { msg } from './diagnostics.mjs'
import { MAX_MATCH_LENGTH, trimPathEnd } from './matching.mjs'
import { evidenceId, recordIds } from './evidence.mjs'

const docs = 'https://docs.aws.amazon.com/lake-formation/latest/dg/'
const gone = new Set(['deleted', 'missing'])
const unavailable = new Set(['deny', 'pending', 'revoked', 'rejected', 'expired', 'unavailable', 'deleted'])
const available = new Set(['allow', 'accepted', 'active', 'available'])
const registrationCodes = {
  lf: 'fact.registrationLf',
  hybrid: 'fact.registrationHybrid',
  unregistered: 'fact.registrationUnregistered',
  unknown: 'fact.registrationUnknown',
}

function decision(status, rule, key, descriptor, records, source, kind = status === 'unknown' ? 'missingEvidence' : 'documented') {
  const ids = recordIds(records)
  return {
    status,
    evidence: [{ id: evidenceId(descriptor.code, ids, key, rule, status, descriptor.params, source, kind), rule, ...descriptor, records: ids, sources: [{ url: docs + source }], kind }],
  }
}

export function catalogIdFor(resource, resources, { includeLinks = false } = {}) {
  const seen = new Set()
  const account = resource?.account
  const region = resource?.region
  const inScope = candidate => candidate && (account === undefined || candidate.account === account)
    && (region === undefined || candidate.region === region)
  const isCatalog = candidate => candidate?.type === 'catalog' || includeLinks && candidate?.type === 'catalogLink'
  let declaredCatalog
  while (resource && !seen.has(resource.id)) {
    if (isCatalog(resource)) return resource.id
    seen.add(resource.id)
    const declared = resources.get(resource.catalogId)
    if (!declaredCatalog && isCatalog(declared) && inScope(declared)) declaredCatalog = declared.id
    const parent = resources.get(resource.parentId ?? resource.catalogId)
    resource = inScope(parent) ? parent : undefined
  }
  return declaredCatalog
}

export function tagPolicyScope(selector, expression, resource, resources, resourceCatalogId) {
  const expressionCatalog = catalogIdFor(expression, resources) ?? expression?.catalogId;
  const catalog = selector.catalogId ?? expressionCatalog;
  const anchor = resources.get(catalog);
  if ((catalog && catalog !== resourceCatalogId) || (expressionCatalog && expressionCatalog !== resourceCatalogId)) return;
  for (const scope of [anchor, expression]) {
    if ((scope?.account && scope.account !== resource.account) || (scope?.region && scope.region !== resource.region)) return;
  }
  return { account: anchor?.account ?? expression?.account, region: anchor?.region ?? expression?.region };
}

const linkTypes = new Set(['catalogLink', 'databaseLink', 'tableLink'])

/**
 * The resource a Resource Link points to, as the calculation follows it: one hop to a resource that exists,
 * is not deleted and is not itself a link. Undefined otherwise.
 */
export function linkTarget(snapshot, link, resources = new Map((snapshot.resources ?? []).map(item => [item.id, item]))) {
  const target = link?.targetId === undefined ? undefined : resources.get(link.targetId)
  if (!target || linkTypes.has(target.type) || deletedGlueObject(snapshot, target, resources)) return undefined
  return target
}

export function deletedGlueObject(snapshot, resource, resources) {
  if (!resource) return undefined
  const visited = new Set()
  const pending = [resource]
  while (pending.length) {
    const item = pending.pop()
    if (visited.has(item.id)) continue
    visited.add(item.id)
    if (item.deleted === true || item.mappingDeleted === true || [item.lifecycle, item.status, item.mappingStatus].some(state => gone.has(state))) return item
    for (const id of [item.catalogId, item.parentId]) {
      if (!id || visited.has(id)) continue
      const ancestor = resources ? resources.get(id) : snapshot.resources?.find(candidate => candidate.id === id)
      if (ancestor && ancestor.account === item.account && ancestor.region === item.region) pending.push(ancestor)
    }
  }
  return undefined
}

export function s3Path(value, { exact = false } = {}) {
  if (typeof value !== 'string' || value.length > MAX_MATCH_LENGTH) return undefined
  const uri = value.replace(/^s3a:\/\//, 's3://').replace(/^arn:[^:]+:s3:::/, 's3://')
  if (!/^s3:\/\/[^/]+/.test(uri)) return undefined
  return exact ? uri : trimPathEnd(uri)
}

export const locationPath = resource => s3Path(resource?.locationUri ?? resource?.location ?? resource?.path ?? resource?.prefix ?? resource?.s3Uri)
export const coversS3Path = (prefix, path) => Boolean(prefix && path && (path === prefix || path.startsWith(prefix + '/')))

export function locationPrefix(record) {
  const fields = ['prefix', 'path', 'locationUri', 'location', 's3Uri'].filter(field => record[field] !== undefined)
  const prefix = s3Path(fields.length ? record[fields[0]] : record.name)
  const conflict = fields.slice(1).find(field => s3Path(record[field]) !== prefix)
  return { prefix: conflict ? undefined : prefix, conflict, fields }
}

function registrationInScope(location, resource) {
  return (!resource?.region || !location.region || resource.region === location.region)
    && (!resource?.account || !location.account || resource.account === location.account
      || location.ownerRegistered === true && location.bucketAccount === location.account
        && resource.registrationCatalogId && resource.registrationCatalogId === location.registrationCatalogId)
}

export function registrationLocations(snapshot) {
  return [...(snapshot.locations ?? []), ...(snapshot.resources ?? []).filter(item => item.type === 'location')]
}

export function locationsCovering(snapshot, path, resource, locations = registrationLocations(snapshot)) {
  return locations
    .filter(location => registrationInScope(location, resource) && coversS3Path(locationPrefix(location).prefix, path))
    .sort((first, second) => locationPrefix(second).prefix.length - locationPrefix(first).prefix.length)
}

function mode(value) {
  if (value === 'none') return 'unregistered'
  return ['lf', 'hybrid', 'unregistered'].includes(value) ? value : undefined
}

function locationsComplete(snapshot, resource, resources) {
  const completeness = snapshot.completeness?.locations
  return (typeof completeness === 'string' ? completeness : completeness?.[resource.id]
    ?? completeness?.[catalogIdFor(resource, resources) ?? resource.catalogId] ?? completeness?.[resource.account] ?? completeness?.default) === 'complete'
}

export function registrationFor(snapshot, resource, resources = new Map((snapshot.resources ?? []).map(item => [item.id, item])),
  locations = registrationLocations(snapshot)) {
  const path = resource.type === 'location' ? locationPrefix(resource).prefix : locationPath(resource)
  const explicit = resource.locationId
  const linked = explicit && locations.find(location => location.id === explicit)
  const candidates = linked ? [] : locationsCovering(snapshot, path, resource, locations)
  const location = linked || candidates[0]
  const { prefix, conflict: conflictingPrefix } = location ? locationPrefix(location) : {}
  const duplicate = !linked && candidates[1] && locationPrefix(candidates[1]).prefix === prefix
  const conflictingCandidate = !linked && path && locations.find(candidate => {
    if (!registrationInScope(candidate, resource)) return false
    const facts = locationPrefix(candidate)
    return facts.conflict && facts.fields.some(field => coversS3Path(s3Path(candidate[field]), path))
  })
  const modes = [...new Set([mode(resource.registration), mode(location?.mode), mode(location?.registration)].filter(Boolean))]
  const conflict = !!(duplicate || conflictingPrefix || conflictingCandidate || (linked && ((path && prefix && !coversS3Path(prefix, path))
    || !registrationInScope(linked, resource))) || modes.length > 1)
  const resolved = conflict ? 'unknown' : modes[0] ?? (!location && !explicit && path && locationsComplete(snapshot, resource, resources) ? 'unregistered' : 'unknown')
  const status = resolved === 'unknown' ? 'unknown' : 'allow'
  const descriptor = conflict ? msg('fact.registrationConflict') : msg(registrationCodes[resolved])
  const { evidence } = decision(status, 'R7', 'registration:' + (path ?? ''), descriptor,
    [resource.id, location?.id ?? explicit, duplicate && candidates[1].id, conflictingCandidate?.id], 'hybrid-access-prerequisites.html', conflict ? 'inputConflict' : undefined)
  return { mode: resolved, location: conflict ? undefined : location, path, conflict, evidence }
}

export function shareResourceIds(share) {
  return [share.resourceId, ...(Array.isArray(share.resourceIds) ? share.resourceIds : [])].filter(Boolean)
}

export function evaluateShare(share, resource, consumerAccount, { associated = false } = {}) {
  const records = [resource.id, share?.id]
  const decide = (status, key, descriptor) => decision(status, 'R6', key + ':' + (consumerAccount ?? ''), descriptor, records, 'cross-account-permissions.html')
  if (!share) return decide('unknown', 'share-absent', msg('fact.noShareRecord'))
  const consumer = share.consumerAccount ?? share.recipientAccount
  const producer = share.producerAccount
  const scope = shareResourceIds(share)
  const explicitScope = typeof share.resourceId === 'string' || Array.isArray(share.resourceIds)
  if (producer && producer !== resource.account || consumer && consumerAccount && consumer !== consumerAccount
    || (share.region ?? share.producerRegion) && (share.region ?? share.producerRegion) !== resource.region
    || explicitScope && !scope.includes(resource.id)) {
    return decide('deny', 'share-scope', msg('fact.shareScopeMismatch'))
  }
  if (unavailable.has(share.status) || share.effective === false || share.available === false || share.glueShareResource === false || share.enableHybrid === false) {
    return decide('deny', 'share-unavailable', msg('fact.shareUnavailable'))
  }
  if (!associated && (!scope.length || !consumer || !consumerAccount)) {
    return decide('unknown', 'share-scope', msg('fact.shareScopeUnknown'))
  }
  if ((share.requiresGlueShareResource && share.glueShareResource !== true) || (share.mixedGlueRam && share.enableHybrid !== true)) {
    return decide('unknown', 'share-configuration', msg('fact.shareConfigurationUnknown'))
  }
  if (available.has(share.status) || share.available === true || share.invitationRequired === false && share.organizationEnabled === true) {
    return decide('allow', 'share-available', msg('fact.shareAvailable'))
  }
  return decide('unknown', 'share-state', msg('fact.shareStateUnknown'))
}
