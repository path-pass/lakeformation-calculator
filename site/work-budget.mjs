import { msg } from './diagnostics.mjs';

const maxAuthorizationDepth = 32;

function authorizationDepth(grant, grantsById) {
  const visited = new Set();
  let current = grant;
  while (current && !visited.has(current.id) && visited.size <= maxAuthorizationDepth) {
    visited.add(current.id);
    current = grantsById.get(current.upstreamId);
  }
  return visited.size;
}

function couldMatch(record, resource) {
  if (record.effective === false || record.revoked) return false;
  const selector = record.selector;
  switch (selector?.type) {
    case 'named':
      return selector.resourceId === resource.id || record.permissions?.includes('SUPER_USER') || resource.type === 'location';
    case 'allTables':
      return selector.databaseId === resource.parentId || selector.databaseId === resource.id;
    case 'anyTable':
    case 'tagPolicy':
      return !selector.catalogId || !resource.catalogId || selector.catalogId === resource.catalogId;
    default:
      return false;
  }
}

export function simulationWork(snapshot) {
  const { grants = [], rlsAttachments = [], locations = [], optIns = [], shares = [], samples = {} } = snapshot;
  const resources = [
    ...(snapshot.resources ?? []),
    ...locations.map(location => ({ id: location.id, type: 'location' })),
    ...(snapshot.filters ?? []),
    ...(snapshot.lfTags ?? []),
    ...(snapshot.expressions ?? []),
    ...(snapshot.rlsPolicies ?? []),
  ];
  const generatedUdfGrants = resources.filter(item => item.type === 'udf' && item.defaultSelect === true).length;
  const records = grants.length + generatedUdfGrants + rlsAttachments.length + optIns.length + locations.length + shares.length;
  const work = { scan: resources.length * records, paths: 0, cells: 0, sampleWork: 0, maxDepth: 0 };
  if (simulationBudgetError(work)) return work;

  const grantsById = new Map(grants.map(grant => [grant.id, grant]));
  const depths = new Map(grants.map(grant => [grant, authorizationDepth(grant, grantsById)]));
  work.maxDepth = Math.max(0, ...depths.values());
  if (simulationBudgetError(work)) return work;
  const weights = new Map(grants.map(grant => [grant,
    depths.get(grant) * grant.permissions.reduce((total, action) => total + (['ALL', 'SUPER', 'SUPER_USER'].includes(action) ? 8 : 1), 0),
  ]));
  for (const resource of resources) {
    const cells = ['table', 'view'].includes(resource.type) ? (samples[resource.id]?.length ?? 0) * (resource.columns?.length ?? 0) : 0;
    const paths = grants.filter(grant => couldMatch(grant, resource));
    const attachments = rlsAttachments.filter(attachment => couldMatch(attachment, resource)).length;
    const generated = resource.type === 'table' ? generatedUdfGrants : 0;
    work.cells += cells;
    work.paths += generated + paths.reduce((total, grant) => total + weights.get(grant), 0) + attachments;
    work.sampleWork += cells * Math.max(1, paths.reduce((sum, grant) => sum + depths.get(grant), 0) + attachments + generated);
    if (simulationBudgetError(work)) return work;
  }
  return work;
}

export function simulationBudgetError({ scan, paths, cells, sampleWork, maxDepth }, evaluations = 1) {
  const limits = { cells: 10000, scan: 150000, paths: 12000, sampleWork: 50000 };
  if (maxDepth > maxAuthorizationDepth) return msg('input.budget.depth', { limit: maxAuthorizationDepth });
  for (const [key, value] of Object.entries({ cells, scan, paths, sampleWork })) {
    if (value * evaluations > limits[key]) return msg('input.budget.' + key, { limit: limits[key] });
  }
  return undefined;
}
