export function lookupRequestAttribute(principal, context, key) {
  const match = /^context\.(iam|aws|datazone)\.(.+)$/.exec(key);
  const namespace = match?.[1] ?? 'iam';
  const name = match?.[2] ?? key;
  const qualified = 'context.' + namespace + '.' + name;
  const attributes = context?.attributes;
  const candidates = [
    [attributes, qualified],
    [attributes?.[namespace], name],
    [attributes?.context?.[namespace], name],
  ];
  if (namespace === 'iam') {
    candidates.push([attributes, name], [context?.tags, name],
      [principal?.sessionTags, name], [principal?.tags, name]);
  }
  for (const [values, field] of candidates) {
    if (values && Object.hasOwn(values, field) && values[field] !== undefined) {
      return values[field] === null ? { status: 'absent' } : { status: 'available', value: values[field] };
    }
  }
  return { status: context?.attributesComplete === true ? 'absent' : 'uncollected' };
}

export function matchRequestAttribute(principal, context, key, candidates) {
  const { status, value } = lookupRequestAttribute(principal, context, key);
  if (status === 'uncollected' || !Array.isArray(candidates) || !candidates.every(item => typeof item === 'string')) return 'unknown';
  return status === 'available' && typeof value === 'string' && candidates.includes(value) ? 'allow' : 'deny';
}
