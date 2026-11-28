import { MAX_MATCH_LENGTH, wildcardMatch } from './matching.mjs';
import { evidenceId } from './evidence.mjs';

const source = { url: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html' };
const asArray = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
const and = checks => checks.includes(false) ? false : checks.includes(undefined) ? undefined : true;
const or = checks => checks.includes(true) ? true : checks.includes(undefined) ? undefined : false;
const invert = value => value === undefined ? undefined : !value;

function glob(pattern, value) {
  if (typeof pattern !== 'string' || pattern.includes('${')) return undefined;
  return wildcardMatch(value, pattern);
}

function matchField(item, field, value, ignoreCase = false) {
  const negative = 'Not' + field;
  if (Object.hasOwn(item, field) === Object.hasOwn(item, negative)) return undefined;
  const patterns = asArray(item[field] ?? item[negative]);
  const match = or(patterns.map(pattern => ignoreCase && typeof pattern === 'string'
    ? glob(pattern.toLowerCase(), value.toLowerCase())
    : glob(pattern, value)));
  return Object.hasOwn(item, negative) ? invert(match) : match;
}

function conditionMatch(operator, entries, context) {
  const negative = /^(StringNotEquals|StringNotLike|ArnNotEquals|ArnNotLike)$/.test(operator);
  if (!/^(String|Arn)(Not)?(Equals|Like)$|^(Bool|Null)$/.test(operator)) return undefined;
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) return undefined;
  return and(Object.entries(entries).map(([key, value]) => {
    const contextKey = Object.keys(context).find(candidate => candidate.toLowerCase() === key.toLowerCase());
    if (contextKey === undefined) return undefined;
    const actual = context[contextKey];
    const values = asArray(value);
    if (operator === 'Null') return values.some(expected => String(expected) === String(actual === null));
    if (actual === null) return negative;
    if (Array.isArray(actual)) return undefined;
    const matches = or(values.map(expected => {
      if ([actual, expected].some(value => typeof value === 'string' && value.length > MAX_MATCH_LENGTH)) return undefined;
      if (typeof expected === 'string' && expected.includes('${')) return undefined;
      if (operator === 'Bool') {
        if (!['true', 'false'].includes(String(actual)) || !['true', 'false'].includes(String(expected))) return undefined;
        return String(actual) === String(expected);
      }
      if (typeof actual !== 'string' || typeof expected !== 'string') return undefined;
      return operator.startsWith('Arn') || operator.endsWith('Like') ? glob(expected, actual) : expected === actual;
    }));
    return negative ? invert(matches) : matches;
  }));
}

function principalMatch(statement, principal) {
  const value = statement.Principal ?? statement.NotPrincipal;
  if (value === undefined || statement.NotPrincipal !== undefined) return { match: undefined };
  const aws = value === '*' ? ['*'] : asArray(value?.AWS);
  if (!aws.length) return { match: undefined };
  let match = false;
  let direct = false;
  let independent = false;
  for (const candidate of aws) {
    if (candidate === '*') {
      match = true;
      independent = true;
      direct ||= Object.entries(statement.Condition ?? {}).some(([operator, keys]) =>
        ['ArnEquals', 'ArnLike', 'StringEquals', 'StringLike'].includes(operator)
        && Object.keys(keys ?? {}).some(key => key.toLowerCase() === 'aws:principalarn'));
    } else if (principal.arn && candidate === principal.arn) {
      match = true;
      independent = true;
      direct ||= ['iamUser', 'iamSession'].includes(principal.type);
    } else if (principal.roleArn && candidate === principal.roleArn) {
      match = true;
      independent = true;
    } else if (typeof candidate === 'string'
      && (candidate === principal.account || /^arn:[^:]+:iam::[^:]+:root$/.test(candidate) && candidate.split(':')[4] === principal.account)) {
      match = true;
    }
  }
  if (!match && !principal.arn) match = undefined;
  return { match, direct, independent: independent || match === undefined };
}

function statements(policies) {
  return asArray(policies).flatMap(policy => Array.isArray(policy)
    ? statements(policy)
    : policy?.Statement === undefined ? [policy] : asArray(policy.Statement));
}

function matchStatements(policies, principal, request, context, resourcePolicy = false) {
  return statements(policies).map(statement => {
    if (!statement || !['Allow', 'Deny'].includes(statement.Effect)) return { effect: 'Deny', match: undefined };
    const { match, direct, independent } = resourcePolicy ? principalMatch(statement, principal) : { match: true };
    return {
      effect: statement.Effect,
      direct,
      independent,
      sid: statement.Sid,
      match: and([
        match,
        matchField(statement, 'Action', request.action, true),
        matchField(statement, 'Resource', request.resource),
        ...Object.entries(statement.Condition ?? {}).map(([operator, entries]) => conditionMatch(operator, entries, context)),
      ]),
    };
  });
}

function equalJson(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
    || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

export function evaluateIam(snapshot, request) {
  function decision(status, code, message, records = [], kind) {
    const action = typeof request.action === 'string' ? request.action.toLowerCase() : null;
    const scope = [request.principalId, action, request.resource, request.resourceAccount, request.scope, canonical(request.context ?? {})];
    return { status, evidence: [{ id: evidenceId(code, [...records].sort(), ...scope), rule: 'R8', message, records, kind, sources: [source] }] };
  }
  const principal = (snapshot.principals ?? []).find(item => item.id === request.principalId);
  if (!principal || typeof request.resource !== 'string' || typeof request.action !== 'string') {
    return decision('unknown', 'R8:iam-request', '未采集完整的 IAM 请求身份、动作或 ARN', [], 'missingEvidence');
  }
  const context = { ...request.context };
  const effectiveArn = principal.roleArn ?? (principal.type === 'iamSession' ? undefined : principal.arn);
  const inferredAccount = request.resource.match(/^arn:[^:]+:[^:]+:[^:]*:([^:]+):/)?.[1];
  const resourceAccount = request.resourceAccount ?? inferredAccount;
  const arnKeys = Object.keys(context).filter(key => key.toLowerCase() === 'aws:principalarn');
  if (effectiveArn && arnKeys.some(key => context[key] !== effectiveArn)) {
    return decision('unknown', 'R8:iam-principal-conflict', 'IAM 请求的 PrincipalArn 与选定主体冲突', [principal.id], 'inputConflict');
  }
  if (effectiveArn && !arnKeys.length) context['aws:PrincipalArn'] = effectiveArn;
  const candidates = (snapshot.iam ?? []).filter(record =>
    record.principalId === principal.id
    && record.action.toLowerCase() === request.action.toLowerCase()
    && record.resource === request.resource
    && (record.resourceAccount === undefined || record.resourceAccount === resourceAccount)
    && (record.scope ?? null) === (request.scope ?? null));
  const resolved = candidates.filter(record => record.status !== undefined
    && equalJson(record.context ?? {}, request.context ?? {}));
  const local = candidates.filter(record => record.policies !== undefined
    && (record.context === undefined || equalJson(record.context, request.context ?? {})));
  const ids = [...new Set([...resolved, ...local].map(record => record.id))];
  if (local.length > 1 || (local.length && resolved.length)
      || new Set(resolved.map(record => record.status)).size > 1) {
    return decision('unknown', 'R8:iam-source-conflict', '同一步骤的 IAM 输入来源重叠或结论冲突', ids, 'inputConflict');
  }
  if (resolved.length) {
    const status = resolved[0].status;
    if (!['allow', 'deny', 'unknown'].includes(status)) {
      return decision('unknown', 'R8:iam-required', '已执行的 IAM 检查需要允许、拒绝或不确定证据', ids, 'inputConflict');
    }
    const reason = resolved[0].reason;
    return decision(status, 'R8:iam-observed', typeof reason === 'string' ? reason : '使用该请求的已解析 IAM 证据', ids);
  }
  if (!local.length) return decision('unknown', 'R8:iam-missing', `未采集 ${request.action} 对 ${request.resource} 的 IAM 证据`, [], 'missingEvidence');
  const { identity, resource, boundary, session, scp, rcp, complete = true } = local[0].policies;
  const evaluate = (policies, isResource = false) => matchStatements(policies, principal, request, context, isResource);
  const identityMatches = evaluate(identity);
  const resourceMatches = evaluate(resource, true);
  const boundaryMatches = evaluate(boundary);
  const sessionMatches = evaluate(session);
  const scpApplies = principal.serviceLinkedRole ? false : scp?.applies;
  const organizationMatches = (policy, applies) => applies === false ? [] : (policy?.levels ?? []).map(level =>
    evaluate(level).map(item => ({ ...item, match: applies !== true && item.match ? undefined : item.match })));
  const scpLevels = organizationMatches(scp, scpApplies);
  const rcpLevels = organizationMatches(rcp, rcp?.applies);
  const denies = [
    ...identityMatches, ...resourceMatches, ...boundaryMatches, ...sessionMatches,
    ...scpLevels.flat(), ...rcpLevels.flat(),
  ].filter(item => item.effect === 'Deny');
  const deny = denies.find(item => item.match === true);
  if (deny) return decision('deny', 'R8:iam-explicit-deny', deny.sid ? `IAM 显式拒绝（${deny.sid}）` : 'IAM 显式拒绝', ids, 'explicitDeny');
  const allows = (items, fullyCollected = true) => or([
    ...items.filter(item => item.effect === 'Allow').map(item => item.match),
    ...(fullyCollected ? [] : [undefined]),
  ]);
  const scpGate = scp === undefined || scpApplies === false ? true
    : scpApplies === true && scp.complete && scpLevels.length ? and(scpLevels.map(allows)) : undefined;
  if (scpGate === false) return decision('deny', 'R8:scp-missing-allow', '至少一个适用 SCP 层级没有 Allow', ids);
  const rcpGate = rcp === undefined || rcp.applies === false || (rcp.applies === true && rcp.complete) ? true : undefined;
  if (!resourceAccount && /^arn:[^:]+:s3:::[^/]/.test(request.resource)) {
    return decision('unknown', 'R8:s3-bucket-account', '未采集 S3 bucket 所属账号，无法确定适用的本地或跨账号 IAM 路径', ids, 'missingEvidence');
  }
  const boundaryGate = boundary === undefined ? true : allows(boundaryMatches, complete);
  const sessionGate = session === undefined ? true : allows(sessionMatches, complete);
  const cross = resourceAccount !== undefined && principal.account !== resourceAccount;
  const needsResource = /^arn:[^:]+:kms:[^:]+:[^:]+:key\//.test(request.resource)
    || /^sts:AssumeRole$/i.test(request.action);
  const hasResourceEvidence = complete && (!cross && !needsResource || resource !== undefined);
  const identityAllow = allows(identityMatches, complete);
  const resourceAllow = allows(resourceMatches, hasResourceEvidence);
  const normal = and([identityAllow, boundaryGate, sessionGate]);
  const directAllow = allows(resourceMatches.filter(item => item.direct));
  const independent = allows(resourceMatches.filter(item => item.independent !== false), hasResourceEvidence);
  const localResourceGrant = or([directAllow, and([independent, boundaryGate, sessionGate])]);
  const access = cross ? and([normal, resourceAllow])
    : or([localResourceGrant, needsResource ? and([normal, resourceAllow]) : normal]);
  const unexpected = !complete || denies.some(item => item.match === undefined);
  const result = and([access, scpGate, rcpGate, unexpected ? undefined : true]);
  if (result === undefined) {
    return decision('unknown', 'R8:iam-incomplete', 'IAM 策略、条件或组织策略证据不足', ids, 'missingEvidence');
  }
  return decision(result ? 'allow' : 'deny', result ? 'R8:iam-allow' : 'R8:iam-implicit-deny',
    result ? '适用 IAM 授权及限制均通过' : '适用 IAM 授权或权限边界未通过', ids);
}

export function resourceArn(resource, resources) {
  if (typeof resource === 'string') return resource;
  if (!resource) return undefined;
  if (resource.arn) return resource.arn;
  const ancestors = [];
  const visited = new Set([resource.id]);
  const findParent = item => resources.find(candidate =>
    candidate.id === (item.parentId ?? item.catalogId ?? resource.catalogId));
  let parent = findParent(resource);
  while (parent && !visited.has(parent.id)) {
    visited.add(parent.id);
    ancestors.unshift(parent);
    parent = findParent(parent);
  }
  const catalogPath = ancestors.filter(item => ['catalog', 'catalogLink'].includes(item.type) && (item.parentId || item.type === 'catalogLink')).map(item => item.name);
  const database = ancestors.findLast(item => ['database', 'databaseLink'].includes(item.type));
  let path;
  switch (resource.type) {
    case 'catalog':
    case 'catalogLink':
      path = ['catalog', ...catalogPath];
      if (resource.parentId || resource.type === 'catalogLink') path.push(resource.name);
      break;
    case 'database':
    case 'databaseLink':
      path = ['database', ...catalogPath, resource.name];
      break;
    case 'table':
    case 'view':
    case 'tableLink':
    case 'udf':
      if (!database) return undefined;
      path = [resource.type === 'udf' ? 'userDefinedFunction' : 'table', ...catalogPath, database.name, resource.name];
      break;
    default:
      return undefined;
  }
  return `arn:${resource.partition ?? 'aws'}:glue:${resource.region}:${resource.account}:${path.join('/')}`;
}
