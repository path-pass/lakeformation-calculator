import { MAX_MATCH_LENGTH, trimPathEnd } from './matching.mjs'
import { evidenceId, recordIds } from './evidence.mjs'

const docs = 'https://docs.aws.amazon.com/lake-formation/latest/dg/'
const gone = new Set(['deleted', 'missing'])
const unavailable = new Set(['deny', 'pending', 'revoked', 'rejected', 'expired', 'unavailable', 'deleted'])
const available = new Set(['allow', 'accepted', 'active', 'available'])

function decision(status, rule, key, message, records, source, kind = status === 'unknown' ? 'missingEvidence' : 'documented') {
  const ids = recordIds(records)
  return {
    status,
    evidence: [{ id: evidenceId(key, ids, rule, status, message, source, kind), rule, message, records: ids, sources: [{ url: docs + source }], kind }],
  }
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
const registrationPrefix = record => s3Path(record.prefix ?? record.path ?? record.locationUri ?? record.location ?? record.s3Uri)

export function locationsCovering(snapshot, path, resource) {
  return (snapshot.locations ?? [])
    .filter(location => (!resource?.account || !location.account || resource.account === location.account)
      && (!resource?.region || !location.region || resource.region === location.region)
      && coversS3Path(registrationPrefix(location), path))
    .sort((first, second) => registrationPrefix(second).length - registrationPrefix(first).length)
}

function mode(value) {
  if (value === 'none') return 'unregistered'
  return ['lf', 'hybrid', 'unregistered'].includes(value) ? value : undefined
}

function locationsComplete(snapshot, resource) {
  const completeness = snapshot.completeness?.locations
  return (typeof completeness === 'string' ? completeness : completeness?.[resource.id]
    ?? completeness?.[resource.catalogId] ?? completeness?.[resource.account] ?? completeness?.default) === 'complete'
}

export function registrationFor(snapshot, resource) {
  const path = locationPath(resource)
  const explicit = resource.locationId
  const linked = explicit && ((snapshot.locations ?? []).find(location => location.id === explicit)
    ?? (snapshot.resources ?? []).find(location => location.type === 'location' && location.id === explicit))
  const candidates = linked ? [] : locationsCovering(snapshot, path, resource)
  const location = linked || candidates[0]
  const prefix = location && registrationPrefix(location)
  const duplicate = !linked && candidates[1] && registrationPrefix(candidates[1]) === prefix
  const modes = [...new Set([mode(resource.registration), mode(location?.mode), mode(location?.registration)].filter(Boolean))]
  const conflict = !!(duplicate || (linked && ((path && prefix && !coversS3Path(prefix, path))
    || resource.region && linked.region && resource.region !== linked.region)) || modes.length > 1)
  const resolved = conflict ? 'unknown' : modes[0] ?? (!location && !explicit && path && locationsComplete(snapshot, resource) ? 'unregistered' : 'unknown')
  const status = resolved === 'unknown' ? 'unknown' : 'allow'
  const message = conflict ? '表主位置和注册记录的范围或模式冲突。' : '对象存储注册模式为 ' + resolved + '。'
  const { evidence } = decision(status, 'R7', 'registration:' + (path ?? ''), message,
    [resource.id, location?.id ?? explicit, duplicate && candidates[1].id], 'hybrid-access-prerequisites.html', conflict ? 'inputConflict' : undefined)
  return { mode: resolved, location: conflict ? undefined : location, path, conflict, evidence }
}

export function shareResourceIds(share) {
  return [share.resourceId, ...(Array.isArray(share.resourceIds) ? share.resourceIds : [])].filter(Boolean)
}

export function evaluateShare(share, resource, consumerAccount, { associated = false } = {}) {
  const records = [resource.id, share?.id]
  const decide = (status, key, message) => decision(status, 'R6', key + ':' + (consumerAccount ?? ''), message, records, 'cross-account-permissions.html')
  if (!share) return decide('unknown', 'share-absent', '未采集适用的跨账号共享记录。')
  const consumer = share.consumerAccount ?? share.recipientAccount
  const producer = share.producerAccount
  const scope = shareResourceIds(share)
  const explicitScope = typeof share.resourceId === 'string' || Array.isArray(share.resourceIds)
  if (producer && producer !== resource.account || consumer && consumerAccount && consumer !== consumerAccount
    || (share.region ?? share.producerRegion) && (share.region ?? share.producerRegion) !== resource.region
    || explicitScope && !scope.includes(resource.id)) {
    return decide('deny', 'share-scope', '共享对象、生产方、接收方或区域与该资源不匹配。')
  }
  if (unavailable.has(share.status) || share.effective === false || share.available === false || share.glueShareResource === false || share.enableHybrid === false) {
    return decide('deny', 'share-unavailable', '共享未激活、未接受、已撤销或缺必要的 Glue/RAM 配置。')
  }
  if (!associated && (!scope.length || !consumer || !consumerAccount)) {
    return decide('unknown', 'share-scope', '未采集共享对象或接收账号的确切范围。')
  }
  if ((share.requiresGlueShareResource && share.glueShareResource !== true) || (share.mixedGlueRam && share.enableHybrid !== true)) {
    return decide('unknown', 'share-configuration', '未采集同用 Glue 资源策略与 RAM 所需的配置。')
  }
  if (available.has(share.status) || share.available === true || share.invitationRequired === false && share.organizationEnabled === true) {
    return decide('allow', 'share-available', '该对象的跨账号共享仍可用。')
  }
  return decide('unknown', 'share-state', '共享可用性或接受状态未采集。')
}
