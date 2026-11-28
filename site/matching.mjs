export const MAX_MATCH_LENGTH = 4096;
const MAX_MATCH_WORK = 65536;

export function wildcardMatch(value, pattern, many = '*', one = '?') {
  if (typeof value !== 'string' || typeof pattern !== 'string'
    || value.length > MAX_MATCH_LENGTH || pattern.length > MAX_MATCH_LENGTH) return undefined;
  if (!pattern.includes(many) && !pattern.includes(one)) return value === pattern;
  if (value.length * Math.ceil(pattern.length / 64) > MAX_MATCH_WORK) return undefined;

  // Match all viable pattern positions in parallel without rescanning the input.
  const masks = new Map();
  let stars = 0n;
  let singles = 0n;
  let next = 1n;
  let previousStar = false;
  for (const char of pattern) {
    if (char === many && previousStar) continue;
    previousStar = char === many;
    if (previousStar) stars |= next;
    else if (char === one) singles |= next;
    else masks.set(char, (masks.get(char) ?? 0n) | next);
    next <<= 1n;
  }
  const skipStars = positions => positions | (positions & stars) << 1n;
  let positions = skipStars(1n);
  for (const char of value) {
    const consume = singles | (masks.get(char) ?? 0n);
    positions = skipStars((positions & stars) | (positions & consume) << 1n);
    if (!positions) return false;
  }
  return Boolean(positions & next);
}

function trailingStart(value, char) {
  let end = value.length;
  while (end && value[end - 1] === char) end--;
  return end;
}

export function trimPathEnd(value) {
  return value.slice(0, trailingStart(value, '/'));
}

export function trimSpaces(value, both = false) {
  const end = trailingStart(value, ' ');
  let start = 0;
  if (both) while (start < end && value[start] === ' ') start++;
  return value.slice(start, end);
}
