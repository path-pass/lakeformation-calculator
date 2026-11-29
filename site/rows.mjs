import { MAX_MATCH_LENGTH, trimSpaces, wildcardMatch } from './matching.mjs';
import { lookupRequestAttribute, matchRequestAttribute } from './request-attributes.mjs';
import { catalogIdFor, deletedGlueObject, evaluateShare, tagPolicyScope } from './resource-facts.mjs';
import { normalizeTags, tagChecks, isLfTags, isTagExpression, savedExpression, savedExpressionRecords } from './lf-tag-input.mjs';
import { evidenceId, recordIds } from './evidence.mjs';
import { msg } from './diagnostics.mjs';

const LF = 'https://docs.aws.amazon.com/lake-formation/latest/dg/';
const DCF = LF + 'partiql-support.html';
const DCF_LIMITS = LF + 'data-filtering-notes.html';
const RLS = LF + 'rls-policies-sql-support.html';
const RLS_ABOUT = LF + 'rls-policies-about.html';
const RLS_LIMITS = LF + 'rls-policies-limitations.html';
const CROSS_RLS = LF + 'rls-policies-cross-account.html';
const ATHENA_VIEW = 'https://docs.aws.amazon.com/athena/latest/ug/lf-athena-limitations.html';

function evidence(id, rule, diagnostic, url, kind = 'documented', records = [], ...scope) {
  const ids = recordIds(records);
  return { id: evidenceId(id, ids, rule, diagnostic.code, diagnostic.params, url, kind, ...scope),
    rule, ...diagnostic, records: ids, sources: [{ url }], kind };
}

function uniqueEvidence(items) {
  return [...new Map(items.map(item => [item.id, item])).values()];
}

function decision(status, evidence = []) {
  return { status, evidence };
}

function combine(operator, parts) {
  const decisive = operator === 'AND' ? 'deny' : 'allow';
  const status = parts.some(part => part.status === decisive) ? decisive
    : parts.some(part => part.status === 'unknown') ? 'unknown'
    : operator === 'AND' ? 'allow' : 'deny';
  return decision(status, uniqueEvidence(parts.flatMap(part => part.evidence)));
}

class PredicateIssue extends Error {
  constructor(diagnostic = msg('row.incompleteInput'), kind = 'invalidInput') {
    super(diagnostic.code);
    this.diagnostic = diagnostic;
    this.kind = kind;
  }
}

const DCF_RESTRICTED = new Set('ctid oid xmin cmin xmax cmax tableoid insertxid deletexid importoid redcatuniqueid'.split(' '));
const KEYWORDS = new Set('AND OR NOT BETWEEN IN LIKE IS NULL TRUE FALSE SELECT FROM WHERE FIRST LAST ASC DESC MISSING CURRENT_DATE DATE TIMESTAMP EXISTS'.split(' '));
const RLS_FUNCTIONS = new Set('CAST EXTRACT LENGTH LOWER MAX MIN SUBSTRING TRIM UPPER'.split(' '));
const RLS_DYNAMIC = /^context\.(iam\.[A-Za-z0-9_+=.:/@-]{1,128}|aws\.(PrincipalAccount|PrincipalArn)|datazone\.projectId)$/;
const comparisonOps = new Set(['=', '<>', '!=', '<', '>', '<=', '>=']);
const fromEnd = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'OFFSET', 'UNION', 'EXCEPT', 'INTERSECT']);

function tokenStream(text, mode) {
  const pattern = /\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\$\{[^}]*\}|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z_0-9]*|<=|>=|<>|!=|[=<>.,()+*-]/gy;
  const result = [];
  let offset = 0;
  while (offset < text.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(text);
    if (!match) throw new PredicateIssue(msg('row.invalidCharacter', { position: offset + 1 }));
    const value = match[0];
    offset = pattern.lastIndex;
    if (/^\s/.test(value)) continue;
    if (value.startsWith('--') || value.startsWith('/*')) {
      if (mode !== 'RLS') throw new PredicateIssue(msg('row.dcfComments'));
      continue;
    }
    result.push(value);
  }
  return result;
}

function parsePredicate(text, resource, mode) {
  const tokens = tokenStream(text, mode);
  const dependencies = new Set();
  const referenceTables = new Map();
  let referenceIssue;
  let hasSubquery = false;
  if (mode === 'RLS') {
    // Track SELECT scopes so FROM inside a function such as EXTRACT is separate from FROM in a subquery.
    const scopes = [{ query: false }];
    let queryCount = 0;
    const unresolved = () => {
      referenceIssue ??= new PredicateIssue(msg('row.referenceScopeUnresolved'), 'unmodeled');
    };
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i].toUpperCase();
      const scope = scopes.at(-1);
      if (token === '(') {
        const query = tokens[i + 1]?.toUpperCase() === 'SELECT';
        scopes.push({ query, from: false, source: false });
        hasSubquery ||= query;
        if (query && ++queryCount > 4) throw new PredicateIssue(msg('row.subqueryLimit'));
      } else if (token === ')' && scopes.length > 1) {
        if (scope.query && !scope.source) unresolved();
        scopes.pop();
      } else if (tokens[i].startsWith('${') && RLS_DYNAMIC.test(tokens[i].slice(2, -1))) {
        dependencies.add(tokens[i].slice(2, -1));
      } else if (scope.query && (['HAVING', 'LIMIT', 'OFFSET', 'WITH', 'UNPIVOT'].includes(token)
        || ['GROUP', 'ORDER'].includes(token) && tokens[i + 1]?.toUpperCase() === 'BY'
        || ['ALL', 'DISTINCT'].includes(token) && tokens[i - 1]?.toUpperCase() === 'SELECT'
        || token === 'AT' && scope.from)) {
        throw new PredicateIssue(msg('row.unsupportedRlsClause', { token }));
      } else if (scope.query && fromEnd.has(token)) {
        scope.from = false;
        if (['UNION', 'EXCEPT', 'INTERSECT'].includes(token)) unresolved();
      } else if (scope.query && scope.from &&
          (token === ',' || token === 'NATURAL' && ['JOIN', 'INNER', 'LEFT', 'RIGHT'].includes(tokens[i + 1]?.toUpperCase())
            || token === 'JOIN' && (['CROSS', 'FULL', 'SEMI', 'ANTI'].includes(tokens[i - 1]?.toUpperCase())
            || tokens[i - 1]?.toUpperCase() === 'OUTER' && tokens[i - 2]?.toUpperCase() === 'FULL'))) {
        throw new PredicateIssue(msg('row.unsupportedRlsJoin'));
      } else if (scope.query && (token === 'FROM' || token === 'JOIN')) {
        if (token === 'FROM') {
          if (scope.source) unresolved();
          scope.from = true;
        } else if (!scope.from) unresolved();
        const parts = [];
        let offset = i + 1;
        while (tokens[offset] && tokens[offset] !== '(') {
          if (parts.length >= 3 || fromEnd.has(tokens[offset].toUpperCase())) break;
          try {
            parts.push(identifier(tokens[offset]).name);
          } catch (error) {
            if (!(error instanceof PredicateIssue)) throw error;
            break;
          }
          offset++;
          if (tokens[offset] !== '.') break;
          offset++;
        }
        if (tokens[offset] === '(' || tokens[offset - 1] === '.' || !parts.length) {
          unresolved();
        } else if (parts.length < 2) {
          referenceIssue = new PredicateIssue(msg('row.referenceNeedsQualifiedName'));
        } else {
          referenceTables.set(JSON.stringify(parts), parts);
          dependencies.add(parts.join('.'));
          scope.source = true;
        }
      }
    }
  }
  let index = 0;
  let nesting = 0;
  const peek = () => tokens[index]?.toUpperCase();
  const pop = () => tokens[index++];
  const accept = value => peek() === value && Boolean(pop());
  function expect(value) {
    if (!accept(value)) throw new PredicateIssue(msg('row.expectedToken', { token: value }));
  }
  function nested(parse) {
    if (++nesting > 64) throw new PredicateIssue(msg('row.nestingLimit'), 'unmodeled');
    const value = parse();
    nesting--;
    return value;
  }
  const queryScopes = [];
  function subquery(left) {
    if (mode !== 'RLS') throw new PredicateIssue(msg('row.dcfSubquery'));
    expect('SELECT');
    if (referenceIssue) throw referenceIssue;
    const sources = [];
    const projections = [];
    const conditions = [];
    queryScopes.push(sources);
    function sourceTable() {
      const parts = [identifier(pop()).name];
      while (accept('.')) parts.push(identifier(pop()).name);
      const names = [parts, parts.slice(-2), parts.slice(-1)];
      if (accept('AS') || peek() && ![')', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'WHERE', 'ON'].includes(peek())) {
        names.push([identifier(pop()).name]);
      }
      sources.push({ names, table: resource.resolveReferenceTable?.(parts) });
    }
    try {
      do {
        projections.push(accept('*') ? { kind: 'star' } : value());
      } while (accept(','));
      expect('FROM');
      sourceTable();
      while (['JOIN', 'INNER', 'LEFT', 'RIGHT'].includes(peek())) {
        if (accept('LEFT') || accept('RIGHT')) accept('OUTER');
        else accept('INNER');
        expect('JOIN');
        sourceTable();
        expect('ON');
        conditions.push(or());
      }
      if (accept('WHERE')) conditions.push(or());
      expect(')');
    } catch (error) {
      if (!(error instanceof PredicateIssue) || ['row.rlsFunctionUnsupported', 'row.invalidAttribute', 'row.functionArgumentMismatch'].includes(error.diagnostic.code)) throw error;
      throw new PredicateIssue(msg('row.subquerySyntaxUnverified'), 'unmodeled');
    } finally {
      queryScopes.pop();
    }
    return { kind: 'subquery', left, projections, conditions, sources };
  }
  function identifier(token) {
    if (token?.startsWith('"')) return { name: token.slice(1, -1).replaceAll('""', '"'), quoted: true };
    if (!token || !/^[A-Za-z_]\w*$/.test(token) || KEYWORDS.has(token.toUpperCase())) {
      throw new PredicateIssue(token === undefined ? msg('row.columnReferenceMissing') : msg('row.invalidColumnReference', { token }));
    }
    return { name: token };
  }
  function atom() {
    if (accept('(')) {
      const expression = nested(or);
      expect(')');
      return expression;
    }
    if (accept('EXISTS')) {
      expect('(');
      return subquery();
    }
    if (accept('NULL')) return { kind: 'literal', value: null };
    if (accept('TRUE')) return { kind: 'literal', value: true };
    if (accept('FALSE')) return { kind: 'literal', value: false };
    if (mode === 'RLS' && accept('CURRENT_DATE')) return { kind: 'today' };
    if (mode === 'RLS' && (peek() === 'DATE' || peek() === 'TIMESTAMP')) {
      const type = pop().toLowerCase();
      const value = pop();
      if (!value?.startsWith("'")) throw new PredicateIssue(msg('row.literalNeedsString', { type }));
      return { kind: 'literal', value: value.slice(1, -1), type };
    }
    const token = pop();
    if (!token) throw new PredicateIssue(msg('row.missingOperand'));
    if (/^\d|^\.\d/.test(token)) return { kind: 'number', raw: token };
    if (token.startsWith("'")) return { kind: 'literal', value: token.slice(1, -1).replaceAll("''", "'") };
    if (token.startsWith('${')) {
      const key = token.slice(2, -1);
      if (mode !== 'RLS' || !RLS_DYNAMIC.test(key)) throw new PredicateIssue(msg('row.invalidAttribute'));
      dependencies.add(key);
      return { kind: 'attribute', key };
    }
    if (accept('(')) {
      const fn = token.toUpperCase();
      if (mode !== 'RLS') throw new PredicateIssue(msg('row.dcfFunction'));
      if (!RLS_FUNCTIONS.has(fn)) throw new PredicateIssue(msg('row.rlsFunctionUnsupported', { name: token }));
      if (fn === 'SUBSTRING') {
        const arg = nested(value);
        const comma = accept(',');
        if (!comma) expect('FROM');
        function position(minimum) {
          const token = pop();
          if (!/^\d+$/.test(token) || Number(token) < minimum) {
            throw new PredicateIssue(msg('row.functionArgumentMismatch', { name: fn }));
          }
          return Number(token);
        }
        const start = position(1);
        const length = accept(comma ? ',' : 'FOR') ? position(0) : undefined;
        expect(')');
        return { kind: 'function', fn, arg, start, length };
      }
      if (fn === 'EXTRACT') {
        if (!['YEAR', 'MONTH', 'DAY'].includes(peek())) throw new PredicateIssue(msg('row.functionArgumentMismatch', { name: fn }));
        pop();
        expect('FROM');
      }
      if (fn === 'TRIM') {
        const direction = ['BOTH', 'LEADING', 'TRAILING'].includes(peek()) && pop().toUpperCase();
        const first = peek() === 'FROM' ? undefined : nested(value);
        if (accept('FROM')) {
          const arg = nested(value);
          expect(')');
          return { kind: 'function', fn, arg, direction: direction || 'BOTH', characters: first };
        }
        if (!first || direction) throw new PredicateIssue(msg('row.functionArgumentMismatch', { name: fn }));
        expect(')');
        return { kind: 'function', fn, arg: first };
      }
      if (fn === 'CAST') {
        throw new PredicateIssue(msg('row.functionObservationRequired', { name: fn }), 'unmodeled');
      }
      const arg = nested(or);
      expect(')');
      return { kind: 'function', fn, arg };
    }
    const path = [identifier(token)];
    while (accept('.')) path.push(identifier(pop()));
    if (path.length > 5) throw new PredicateIssue(msg('row.fieldPathLimit'));
    if (queryScopes.length) {
      const names = path.map(part => part.name);
      const scopes = [...queryScopes].reverse();
      return { kind: 'referenceColumn', names, resolveType() {
        if (!resource.resolveReferenceTable) return undefined;
        let table = resource;
        let field = names;
        for (const scope of scopes) {
          const matches = scope.flatMap(source => {
            const prefix = source.names.find(parts => parts.length < names.length &&
              parts.every((part, i) => part.toLowerCase() === names[i].toLowerCase()));
            return prefix ? [{ table: source.table, field: names.slice(prefix.length) }] : [];
          });
          if (matches.length) {
            table = matches.length === 1 ? matches[0].table : undefined;
            field = matches[0].field;
            break;
          }
        }
        const columns = table && resolveColumns(table, field);
        const type = columns?.length === 1 && describeType(columns[0].type, mode);
        if (!type) throw new PredicateIssue(msg('row.referenceScopeUnresolved'), 'unmodeled');
        return type;
      } };
    }
    const matches = resolveColumns(resource, path.map(part => part.name), path.map(part => mode === 'DCF' && part.quoted));
    if (!Array.isArray(resource.columns)) throw new PredicateIssue(msg('row.schemaMissing'), 'missingEvidence');
    if (matches.length !== 1) throw new PredicateIssue(msg(matches.length ? 'row.ambiguousColumn' : 'row.unknownColumn',
      { column: path.map(part => part.name).join('.') }));
    const column = matches[0];
    const top = resolveColumns(resource, [path[0].name], [mode === 'DCF' && path[0].quoted])[0];
    if (mode === 'DCF' && path.length > 1 && top?.partitionKey) throw new PredicateIssue(msg('row.dcfNestedPartition'));
    if (mode === 'DCF' && path.some(part => DCF_RESTRICTED.has(part.name.toLowerCase()))) throw new PredicateIssue(msg('row.dcfReservedColumn'));
    if (column.type && !isBoundedColumnType(column.type)) {
      throw new PredicateIssue(msg('row.columnTypeLimit', { column: column.name }), 'inputLimit');
    }
    const type = describeType(column.type, mode);
    if (!type) throw column.type
      ? new PredicateIssue(msg('row.columnTypeUnsupported', { column: column.name, type: column.type }))
      : new PredicateIssue(msg('row.columnTypeMissing', { column: column.name }), 'missingEvidence');
    dependencies.add(column.name);
    return { kind: 'column', column, type };
  }
  function signed() {
    if (peek() !== '-' && peek() !== '+') return atom();
    const sign = pop();
    const arg = atom();
    if (arg.kind === 'number') return { ...arg, raw: sign + arg.raw };
    if (mode !== 'RLS' || sign !== '-') throw new PredicateIssue(msg('row.invalidUnary'));
    return { kind: 'function', fn: 'NEGATE', arg };
  }
  function chain(parse, operators, kind) {
    let value = parse();
    while (operators.includes(peek())) {
      const op = pop().toUpperCase();
      value = { kind, op, left: value, right: parse() };
    }
    return value;
  }
  const term = () => mode === 'RLS' ? chain(signed, ['*'], 'arithmetic') : signed();
  const value = () => mode === 'RLS' ? chain(term, ['+', '-'], 'arithmetic') : term();
  function compare() {
    const left = value();
    if (accept('IS')) {
      const negated = accept('NOT');
      expect('NULL');
      if (mode === 'DCF' && left.column?.partitionKey) throw new PredicateIssue(msg('row.dcfPartitionNull'));
      return { kind: 'nullTest', left, negated };
    }
    const negated = accept('NOT');
    let node;
    if (accept('BETWEEN')) {
      const lower = value();
      expect('AND');
      node = { kind: 'logic', op: 'AND', left: { kind: 'compare', op: '>=', left, right: lower }, right: { kind: 'compare', op: '<=', left, right: value() } };
    } else if (accept('IN')) {
      if (!accept('(')) {
        if (mode !== 'RLS') throw new PredicateIssue(msg('row.dcfInLiteralList'));
        node = { kind: 'contains', left, right: value() };
      } else if (peek() === 'SELECT') node = subquery(left);
      else {
        const list = [value()];
        while (accept(',')) list.push(value());
        expect(')');
        node = { kind: 'in', left, list };
      }
    } else if (accept('LIKE')) node = { kind: 'compare', op: 'LIKE', left, right: value() };
    else if (!negated && comparisonOps.has(peek())) node = { kind: 'compare', op: pop(), left, right: value() };
    else if (negated) throw new PredicateIssue(msg('row.notNeedsOperator'));
    else return left;
    return negated ? { kind: 'not', arg: node } : node;
  }
  const not = () => accept('NOT') ? { kind: 'not', arg: nested(not) } : compare();
  const and = () => chain(not, ['AND'], 'logic');
  const or = () => chain(and, ['OR'], 'logic');
  const tree = or();
  if (index !== tokens.length) throw new PredicateIssue(msg('row.unexpectedToken', { token: tokens[index] }));
  return { tree, dependencies: [...dependencies], hasSubquery, referenceIssue, referenceTables: [...referenceTables.values()] };
}

function columnPath(column) {
  const path = column.path ?? column.nestedPath;
  return Array.isArray(path) && path.every(part => typeof part === 'string') ? path : [column.name];
}

function resolveColumns(resource, path, quoted = []) {
  return (resource.columns ?? []).filter(column => {
    const actual = columnPath(column);
    return actual.length === path.length && actual.every((part, i) =>
      quoted[i] ? part === path[i] : part.toLowerCase() === path[i].toLowerCase());
  });
}

export function isBoundedColumnType(raw) {
  if (typeof raw !== 'string' || raw.length > 512 || !raw.trim()) return false;
  let depth = 0;
  let quoted = false;
  for (const char of raw) {
    if (char === '`') quoted = !quoted;
    if (quoted) continue;
    if (char === '<' && ++depth > 16) return false;
    if (char === '>' && --depth < 0) return false;
  }
  return depth === 0 && !quoted;
}

function describeType(raw, mode) {
  if (!isBoundedColumnType(raw)) return null;
  const type = raw.toLowerCase().replace(/\s/g, '');
  if (/^(string|varchar|char)(\(\d+\))?$/.test(type)) return { kind: 'string', fixed: type.startsWith('char') };
  if (type === 'boolean' || (mode === 'RLS' && type === 'bool')) return { kind: 'boolean' };
  if (['int', 'integer', 'bigint', 'long'].includes(type) || (mode === 'RLS' && ['tinyint', 'smallint', 'int2', 'int4', 'int8'].includes(type))) {
    const wide = ['bigint', 'long', 'int8'].includes(type);
    const bits = wide ? 64 : type === 'tinyint' ? 8 : ['smallint', 'int2'].includes(type) ? 16 : 32;
    return { kind: 'exact', precision: { 8: 3, 16: 5, 32: 10, 64: 19 }[bits], scale: 0, bits, wire: wide ? 'string' : 'number' };
  }
  const decimal = /^(decimal|numeric)(?:\((\d+)(?:,(\d+))?\))?$/.exec(type);
  if (decimal) {
    const precision = Number(decimal[2] ?? 10);
    const scale = Number(decimal[3] ?? 0);
    return precision >= 1 && precision <= 38 && scale <= precision ? { kind: 'exact', precision, scale, wire: 'string' } : null;
  }
  if (['float', 'double'].includes(type) || (mode === 'RLS' && ['real', 'float4', 'float8', 'doubleprecision'].includes(type))) {
    return { kind: 'float', single: ['float', 'float4', 'real'].includes(type) };
  }
  if (mode !== 'RLS') return null;
  if (/^(nvarchar|nchar)(\(\d+\))?$/.test(type)) return { kind: 'string', fixed: type.startsWith('nchar') };
  if (['date', 'timestamp', 'timestamptz', 'binary', 'varbinary', 'void'].includes(type)) return { kind: type };
  if (type.startsWith('array<') && type.endsWith('>')) {
    const item = describeType(type.slice(6, -1), mode);
    return item && { kind: 'array', item };
  }
  return null;
}

function exact(raw, type) {
  const parts = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(raw);
  if (!parts) throw new PredicateIssue(msg('row.exactNeedsDecimal'));
  const integer = (parts[2] ?? '').replace(/^0+/, '');
  const decimal = parts[3] ?? parts[4] ?? '';
  if (integer.length + decimal.length > 38) throw new PredicateIssue(msg('row.exactPrecisionLimit'), 'unmodeled');
  if (type && (integer.length > type.precision - type.scale || decimal.length > type.scale)) {
    throw new PredicateIssue(msg('row.columnPrecisionLimit'));
  }
  const value = BigInt(parts[1] + (integer + decimal || '0'));
  if (type?.bits) {
    const signBit = 1n << BigInt(type.bits - 1);
    if (value < -signBit || value >= signBit) throw new PredicateIssue(msg('row.integerRange'));
  }
  return { kind: 'exact', value, scale: decimal.length, precision: Math.max(1, integer.length + decimal.length) };
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function scalar(raw, type, sample = false) {
  if (raw === null) return null;
  if (typeof raw === 'string' && raw.length > MAX_MATCH_LENGTH) {
    throw new PredicateIssue(msg('row.stringLengthLimit', { limit: MAX_MATCH_LENGTH }), 'inputLimit');
  }
  if (type.kind === 'exact') {
    if (sample && (typeof raw !== type.wire || (type.wire === 'number' && !Number.isSafeInteger(raw)))) {
      throw new PredicateIssue(msg(type.wire === 'string' ? 'row.sampleNeedsDecimalString' : 'row.sampleNeedsSafeInteger'));
    }
    return exact(String(raw), type);
  }
  if (type.kind === 'float') {
    if (sample && typeof raw !== 'number') throw new PredicateIssue(msg('row.floatNeedsJsonNumber'));
    const value = type.single ? Math.fround(Number(raw)) : Number(raw);
    if (!Number.isFinite(value)) throw new PredicateIssue(msg('row.floatRange'));
    return { kind: 'float', value };
  }
  if (type.kind === 'array' && Array.isArray(raw)) return { kind: 'array', values: raw.map(item => scalar(item, type.item, sample)) };
  if (type.kind === 'boolean' && typeof raw === 'boolean') return raw;
  if (type.kind === 'string' && typeof raw === 'string') return { kind: 'string', value: type.fixed ? trimSpaces(raw) : raw };
  if (type.kind === 'date' && validDate(raw)) return { kind: 'date', value: raw };
  if (type.kind === 'timestamp' && typeof raw === 'string' && /^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/.test(raw) && validDate(raw.slice(0, 10))) {
    const [time, fraction = ''] = raw.split('.');
    return { kind: 'timestamp', value: time + '.' + fraction.padEnd(6, '0') };
  }
  if (['binary', 'varbinary', 'timestamptz'].includes(type.kind)) {
    throw new PredicateIssue(msg('row.valueTypeUnmodeled', { type: type.kind }), 'unmodeled');
  }
  throw new PredicateIssue(msg('row.valueTypeMismatch', { type: type.kind }));
}

function valueAt(object, key) {
  return object && Object.hasOwn(object, key) ? object[key] : undefined;
}

function sampleField(row, column, mode) {
  let value = row;
  for (const part of columnPath(column)) {
    if (value === null) return null;
    const actual = valueAt(value, part);
    if (actual !== undefined || mode !== 'RLS' || !value) value = actual;
    else {
      const matching = Object.keys(value).filter(key => key.toLowerCase() === part.toLowerCase());
      value = matching.length === 1 ? value[matching[0]] : undefined;
    }
  }
  return value;
}

const TRUE = 1;
const FALSE = 2;
const NULL = 4;
const MAYBE = TRUE | FALSE | NULL;

function condition(value) {
  return value === null ? NULL : value === true ? TRUE : value === false ? FALSE : value;
}

function logic(op, left, right) {
  let result = 0;
  for (const a of [TRUE, FALSE, NULL]) {
    if (!(left & a)) continue;
    for (const b of [TRUE, FALSE, NULL]) {
      if (!(right & b)) continue;
      const absorbing = op === 'AND' ? FALSE : TRUE;
      result |= a === absorbing || b === absorbing ? absorbing : a === NULL || b === NULL ? NULL : a;
    }
  }
  return result;
}

function toApprox(value) {
  if (value.kind !== 'exact') return value.value;
  const approximate = Number(`${value.value}e-${value.scale}`);
  if (value.scale === 0 ? BigInt(approximate) !== value.value : value.precision > 15) {
    throw new PredicateIssue(msg('row.approximationLosesPrecision'), 'unmodeled');
  }
  return approximate;
}

function commonExact(left, right) {
  const scale = Math.max(left.scale, right.scale);
  const integer = Math.max(left.precision - left.scale, right.precision - right.scale);
  if (integer + scale > 38) throw new PredicateIssue(msg('row.alignmentPrecisionLimit'), 'unmodeled');
  return [left.value * 10n ** BigInt(scale - left.scale), right.value * 10n ** BigInt(scale - right.scale), scale];
}

function evaluateComparison(op, a, b) {
  if (typeof a === 'number') a = a === TRUE ? true : a === FALSE ? false : a === NULL ? null : undefined;
  if (typeof b === 'number') b = b === TRUE ? true : b === FALSE ? false : b === NULL ? null : undefined;
  if (a === undefined || b === undefined) return MAYBE;
  if (a === null || b === null) return NULL;
  const kind = value => value.kind ?? typeof value;
  const numeric = value => ['exact', 'float'].includes(value.kind);
  if (kind(a) !== kind(b) && !(numeric(a) && numeric(b))) throw new PredicateIssue(msg('row.comparisonTypeMismatch'));
  if (op === 'LIKE') {
    const match = wildcardMatch(a.value, b.value, '%', '_');
    if (match === undefined) throw new PredicateIssue(msg('row.likeWorkLimit'), 'inputLimit');
    return match ? TRUE : FALSE;
  }
  let x = typeof a === 'boolean' ? a : a.value;
  let y = typeof b === 'boolean' ? b : b.value;
  if (a.kind === 'exact' && b.kind === 'exact') [x, y] = commonExact(a, b);
  else if (a.kind === 'float' || b.kind === 'float') {
    x = toApprox(a);
    y = toApprox(b);
  }
  const comparisons = { '=': x === y, '<>': x !== y, '!=': x !== y, '>': x > y, '>=': x >= y, '<': x < y, '<=': x <= y };
  return comparisons[op] ? TRUE : FALSE;
}

const simpleType = kind => ({ kind });
const functionType = { UPPER: 'string', LOWER: 'string', LENGTH: 'string', TRIM: 'string', SUBSTRING: 'string' };

function compileTree(node, mode, expected) {
  const compile = (child, type) => compileTree(child, mode, type);
  const numeric = type => ['exact', 'float'].includes(type?.kind);
  const literal = (type, run) => ({ type, run, constant: true });
  function checkComparison(left, right, op) {
    const a = left.type?.kind;
    const b = right.type?.kind;
    if ([a, b].some(kind => !kind || kind === 'null')) return;
    if (op === 'LIKE' && (a !== 'string' || b !== 'string')) throw new PredicateIssue(msg('row.likeNeedsStrings'));
    if (a !== b && !(mode === 'RLS' && numeric(left.type) && numeric(right.type))) {
      throw new PredicateIssue(msg('row.comparisonTypeMismatch'));
    }
    if (['array', 'void'].includes(a) || (a === 'boolean' && !['=', '!=', '<>'].includes(op))) {
      throw new PredicateIssue(msg('row.comparisonUnsupported'));
    }
    if (mode === 'RLS' && a === 'exact' && b === 'exact' && Number.isInteger(left.type.precision) && Number.isInteger(right.type.precision)) {
      commonExact({ ...left.type, value: 0n }, { ...right.type, value: 0n });
    }
  }
  function read(state, detail, get) {
    try {
      const value = get();
      if (value !== undefined) return value;
      state.issues.push(new PredicateIssue(detail, 'missingEvidence'));
    } catch (error) {
      if (!(error instanceof PredicateIssue)) throw error;
      state.issues.push(error);
    }
    return undefined;
  }
  function boolean(child) {
    if (mode === 'DCF' && !['logic', 'not', 'compare', 'nullTest', 'in'].includes(child.kind)) {
      throw new PredicateIssue(msg('row.dcfComparisonRequired'));
    }
    const compiled = compile(child);
    if (compiled.type && !['boolean', 'null'].includes(compiled.type.kind)) throw new PredicateIssue(msg('row.booleanOperandRequired'));
    return state => {
      const result = condition(compiled.run(state));
      return result === undefined ? MAYBE : result;
    };
  }
  switch (node.kind) {
    case 'column':
      return {
        type: node.type,
        run: state => read(state, msg('row.sampleColumnMissing', { column: node.column.name }), () => {
          const value = sampleField(state.row, node.column, mode);
          return value === undefined ? undefined : scalar(value, node.type, true);
        }),
      };
    case 'literal': {
      const kind = node.type ?? (node.value === null ? 'null' : typeof node.value);
      const type = simpleType(kind === 'string' && ['string', 'date', 'timestamp'].includes(expected?.kind) ? expected.kind : kind);
      const value = node.value === null ? null : scalar(node.value, type.kind === 'string' ? expected ?? type : type);
      return literal(type, () => value);
    }
    case 'number': {
      const type = expected?.kind === 'float' ? expected : /e/i.test(node.raw) ? simpleType('float') : null;
      const value = type ? scalar(node.raw, type) : exact(node.raw, mode === 'DCF' && expected?.kind === 'exact' ? expected : undefined);
      return literal(type ?? value, () => value);
    }
    case 'today':
      return {
        type: simpleType('date'),
        run: state => read(state, msg('row.requestTimeMissing'), () => {
          const time = state.requestTime;
          if (typeof time !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/i.test(time)) return undefined;
          const date = new Date(time);
          return Number.isNaN(date.valueOf()) ? undefined : { kind: 'date', value: date.toISOString().slice(0, 10) };
        }),
      };
    case 'attribute':
      return {
        type: simpleType('string'),
        constant: true,
        run: state => read(state, msg('row.attributeMissing', { attribute: node.key }), () => {
          const attribute = lookupRequestAttribute(state.principal, state, node.key);
          if (attribute.status === 'uncollected') return undefined;
          return scalar(attribute.status === 'absent' ? null : attribute.value, simpleType('string'));
        }),
      };
    case 'referenceColumn':
      return { type: node.resolveType() };
    case 'subquery': {
      const left = node.left && compile(node.left);
      if (left && !['column', 'referenceColumn'].includes(node.left.kind)) throw new PredicateIssue(msg('row.inNeedsColumn'));
      if (left?.type?.kind === 'string' && !left.type.fixed &&
          (node.projections.length !== 1 || !['column', 'referenceColumn'].includes(node.projections[0].kind))) {
        throw new PredicateIssue(msg('row.stringInProjection'));
      }
      if (left?.type?.kind === 'string' && !left.type.fixed && node.left.names) {
        const qualifiers = node.left.names.slice(0, -1).map(name => name.toLowerCase());
        if (node.sources.some(source => source.names.some(parts => qualifiers.includes(parts.at(-1).toLowerCase())))) {
          throw new PredicateIssue(msg('row.stringInQualifier'));
        }
      }
      for (const item of node.projections) {
        if (item.kind === 'star') {
          if (left) throw new PredicateIssue(msg('row.subquerySyntaxUnverified'), 'unmodeled');
          continue;
        }
        const projection = compile(item, left?.type);
        if (left && node.projections.length === 1) checkComparison(left, projection, '=');
      }
      for (const condition of node.conditions) boolean(condition);
      return { type: simpleType('boolean'), run: state => read(state, undefined, () => {
        throw new PredicateIssue(msg('row.subqueryObservationRequired'), 'unmodeled');
      }) };
    }
    case 'not': {
      const arg = boolean(node.arg);
      return { type: simpleType('boolean'), run: state => {
        const bits = arg(state);
        return (bits & NULL) | ((bits & TRUE) << 1) | ((bits & FALSE) >> 1);
      } };
    }
    case 'logic': {
      const left = boolean(node.left);
      const right = boolean(node.right);
      return { type: simpleType('boolean'), run: state => logic(node.op, left(state), right(state)) };
    }
    case 'nullTest': {
      const left = compile(node.left);
      if (mode === 'DCF' && node.left.kind !== 'column') throw new PredicateIssue(msg('row.dcfNullNeedsColumn'));
      return { type: simpleType('boolean'), run: state => {
        const value = left.run(state);
        if (value === undefined) return MAYBE;
        if (typeof value === 'number' && (value & NULL) && value !== NULL) return TRUE | FALSE;
        return (value === null || value === NULL) !== node.negated;
      } };
    }
    case 'in': {
      if (!['column', 'referenceColumn'].includes(node.left.kind)) throw new PredicateIssue(msg('row.inNeedsColumn'));
      const left = compile(node.left);
      const list = node.list.map(item => compile(item, left.type));
      for (const member of list) {
        if (!member.constant) throw new PredicateIssue(msg('row.inNeedsConstants'));
        checkComparison(left, member, '=');
      }
      return { type: simpleType('boolean'), run: state => {
        const x = left.run(state);
        return list.reduce((bits, member) => logic('OR', bits, evaluateComparison('=', x, member.run(state))), FALSE);
      } };
    }
    case 'contains': {
      const right = compile(node.right);
      const left = compile(node.left, right.type?.item);
      if (right.type?.kind !== 'array' || !left.constant) throw new PredicateIssue(msg('row.arrayInNeedsOperands'));
      checkComparison(left, { type: right.type.item }, '=');
      return { type: simpleType('boolean'), run: state => {
        const a = left.run(state);
        const b = right.run(state);
        if (a === undefined || b === undefined) return MAYBE;
        if (a === null || b === null) return NULL;
        return b.values.reduce((bits, item) => logic('OR', bits, evaluateComparison('=', a, item)), FALSE);
      } };
    }
    case 'compare': {
      let left = compile(node.left, node.right.type);
      const right = compile(node.right, left.type);
      if (node.left.kind === 'literal' && right.type) left = compile(node.left, right.type);
      if (mode === 'DCF' && (node.left.kind !== 'column' || !right.constant)) throw new PredicateIssue(msg('row.dcfComparisonRequired'));
      if (mode === 'RLS' && (left.type?.kind === 'null' || right.type?.kind === 'null')) throw new PredicateIssue(msg('row.rlsNullComparison'));
      checkComparison(left, right, node.op);
      return { type: simpleType('boolean'), run: state => read(state, undefined, () => evaluateComparison(node.op, left.run(state), right.run(state))) };
    }
    case 'arithmetic': {
      const left = compile(node.left);
      const right = compile(node.right);
      if (![left, right].every(arg => !arg.type || numeric(arg.type) || arg.type.kind === 'null')) throw new PredicateIssue(msg('row.arithmeticNeedsNumbers'));
      const float = [left, right].some(arg => arg.type?.kind === 'float');
      return {
        type: simpleType(float ? 'float' : 'exact'),
        run: state => read(state, undefined, () => {
          const a = left.run(state);
          const b = right.run(state);
          if (a === undefined || b === undefined) return undefined;
          if (a === null || b === null) return null;
          if (float) {
            const x = toApprox(a);
            const y = toApprox(b);
            const raw = node.op === '+' ? x + y : node.op === '-' ? x - y : x * y;
            return scalar(raw, simpleType('float'));
          }
          const [x, y, aligned] = node.op === '*' ? [a.value, b.value, a.scale + b.scale] : commonExact(a, b);
          const value = node.op === '+' ? x + y : node.op === '-' ? x - y : x * y;
          const precision = Math.max(aligned, (value < 0n ? -value : value).toString().length);
          if (precision > 38) throw new PredicateIssue(msg('row.arithmeticPrecisionLimit'), 'unmodeled');
          return { kind: 'exact', precision, scale: aligned, value };
        }),
      };
    }
    case 'function': {
      const arg = compile(node.arg);
      if (['MIN', 'MAX', 'EXTRACT'].includes(node.fn)) {
        if (node.fn === 'EXTRACT' && arg.type && arg.type.kind !== 'date') throw new PredicateIssue(msg('row.functionArgumentMismatch', { name: node.fn }));
        return { type: node.fn === 'EXTRACT' ? describeType('int', mode) : arg.type, run: state => read(state, undefined, () => {
          throw new PredicateIssue(msg('row.functionObservationRequired', { name: node.fn }), 'unmodeled');
        }) };
      }
      if (arg.type && arg.type.kind !== 'null' && (functionType[node.fn] ? arg.type.kind !== 'string' : !numeric(arg.type))) {
        throw new PredicateIssue(msg('row.functionArgumentMismatch', { name: node.fn }));
      }
      const characters = node.characters && compile(node.characters);
      if (characters?.type && characters.type.kind !== 'string') throw new PredicateIssue(msg('row.functionArgumentMismatch', { name: node.fn }));
      const returnsString = ['UPPER', 'LOWER', 'TRIM', 'SUBSTRING'].includes(node.fn);
      const type = returnsString ? simpleType('string') : node.fn === 'LENGTH' ? describeType('int', mode) : arg.type;
      return {
        type,
        run: state => {
          const value = arg.run(state);
          if (value === undefined || value === null) return value;
          if (node.direction) {
            // The engine defines how an explicit trim character set is applied.
            return read(state, undefined, () => { throw new PredicateIssue(msg('row.functionObservationRequired', { name: node.fn }), 'unmodeled'); });
          }
          const textFunctions = { UPPER: s => s.toUpperCase(), LOWER: s => s.toLowerCase(), TRIM: s => trimSpaces(s, true) };
          if (node.fn === 'SUBSTRING') {
            const start = node.start - 1;
            return scalar([...value.value].slice(start, node.length === undefined ? undefined : start + node.length).join(''), type);
          }
          if (returnsString) return scalar(textFunctions[node.fn](value.value), type);
          if (node.fn === 'LENGTH') return scalar([...value.value].length, type);
          const zero = value.kind === 'exact' ? 0n : 0;
          return { ...value, value: node.fn === 'NEGATE' || value.value < zero ? -value.value : value.value };
        },
      };
    }
  }
}

// What a condition needs besides the row itself. `observation`: constructs the evaluator never computes, so each
// row needs an observation from the request (context.predicateResults). `today` and `attributes`: request-level
// facts (the request time, dynamic attributes) that decide the rows for every sample alike.
function predicateNeeds(tree) {
  const needs = { observation: false, today: false, attributes: new Set() };
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.kind === 'subquery') needs.observation = true;
    if (node.kind === 'function' && (['MIN', 'MAX', 'EXTRACT', 'CAST'].includes(node.fn) || node.direction)) needs.observation = true;
    if (node.kind === 'today') needs.today = true;
    if (node.kind === 'attribute') needs.attributes.add(node.key);
    for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value);
  })(tree);
  return needs;
}

const knownRequestTime = time => typeof time === 'string' && /(?:Z|[+-]\d\d:\d\d)$/i.test(time) && !Number.isNaN(new Date(time).valueOf());

/** Whether the request lacks a request-level fact the condition depends on, so its rows cannot be decided at all. */
function missingRequestFact(needs, request) {
  if (!request || !needs) return false;
  const context = request.context ?? {};
  if (needs.today && !knownRequestTime(context.requestTime)) return true;
  return [...needs.attributes].some(key => lookupRequestAttribute(request.principal, context, key).status === 'uncollected');
}

function compilePredicate(text, resource, mode, recordId) {
  const rule = mode === 'RLS' ? 'R9' : 'R4';
  const url = mode === 'RLS' ? RLS : DCF;
  const records = [resource.id, recordId];
  const report = (diagnostic, kind, source = url, options = {}) => evidence('predicate', rule, diagnostic, source, kind,
    records, text, options.principalId, options.sampleIndex, options.column);
  let parsed;
  try {
    if (mode === 'RLS' && typeof text === 'string' && !text.trim()) throw new PredicateIssue(msg('row.predicateMissing'));
    if (typeof text !== 'string' || !text.trim()) throw new PredicateIssue(msg('row.predicateMissing'), 'missingEvidence');
    const limit = mode === 'RLS' ? 2048 : 2047;
    if ([...text].length > limit) throw new PredicateIssue(msg('row.predicateLengthLimit', { limit }));
    if (mode === 'DCF' && resource.type && resource.type !== 'table') throw new PredicateIssue(msg('row.dcfNeedsBaseTable'));
    if (mode === 'DCF') {
      for (const column of resource.columns ?? []) {
        if (columnPath(column).some(part => DCF_RESTRICTED.has(part.toLowerCase()))) {
          const error = new PredicateIssue(msg('row.dcfTableReservedColumn', { column: column.name }));
          error.source = DCF_LIMITS;
          throw error;
        }
        if (!column.type) throw new PredicateIssue(msg('row.columnTypeMissing', { column: column.name }), 'missingEvidence');
        if (!isBoundedColumnType(column.type)) throw new PredicateIssue(msg('row.columnTypeLimit', { column: column.name }), 'inputLimit');
        if (!describeType(column.type, mode) && !/^struct(?:\s*<.*>)?$/i.test(column.type)) {
          throw new PredicateIssue(msg('row.dcfTableTypeUnsupported', { type: column.type }));
        }
      }
    }
    parsed = parsePredicate(text, resource, mode);
    if (parsed.referenceIssue) throw parsed.referenceIssue;
    const compiled = compileTree(parsed.tree, mode);
    if (compiled.type && !['boolean', 'null'].includes(compiled.type.kind)) throw new PredicateIssue(msg('row.booleanPredicateRequired'));
    if (mode === 'DCF' && !['logic', 'not', 'compare', 'nullTest', 'in'].includes(parsed.tree.kind)) {
      throw new PredicateIssue(msg('row.dcfComparisonRequired'));
    }
    return {
      ...parsed, status: 'allow', evidence: [], needs: predicateNeeds(parsed.tree),
      evaluate(row, options) {
        const state = { ...options, row, issues: [] };
        let bits;
        try {
          bits = condition(compiled.run(state)) ?? MAYBE;
        } catch (error) {
          if (!(error instanceof PredicateIssue)) throw error;
          state.issues.push(error);
          bits = MAYBE;
        }
        const status = bits === TRUE ? 'allow' : bits & TRUE ? 'unknown' : 'deny';
        const issueEvidence = state.issues.map(issue => report(issue.diagnostic, issue.kind, issue.source, options));
        const observed = options.observed;
        if (status === 'unknown' && state.issues.length && state.issues.every(issue => issue.kind === 'unmodeled') &&
            observed?.id && ['allow', 'deny'].includes(observed.status)) {
          return decision(observed.status, [...issueEvidence, evidence('sample:observed', rule, msg('row.sampleObserved'),
            url, 'observed', [...records, observed.id], text, options.principalId, options.sampleIndex, options.column)]);
        }
        const sampleCode = status === 'allow' ? 'row.sampleAllowed' : status === 'deny' ? 'row.sampleDenied' : 'row.sampleUnknown';
        return decision(status, uniqueEvidence([report(msg(sampleCode), undefined, url, options), ...issueEvidence]));
      },
    };
  } catch (error) {
    if (!(error instanceof PredicateIssue)) throw error;
    const items = [report(error.diagnostic, error.kind, error.source)];
    return { ...parsed, status: error.kind === 'invalidInput' ? 'deny' : 'unknown', evidence: items, evaluate: () => decision('unknown', items) };
  }
}

export function validatePredicate(text, resource, { mode = 'DCF' } = {}) {
  const { status, evidence, dependencies = [], hasSubquery = false, referenceTables = [], referenceIssue } =
    compilePredicate(text, resource, mode);
  return { status, evidence, dependencies, hasSubquery, referenceTables, referencesResolved: !referenceIssue && status === 'allow' };
}

export function evaluatePredicate(text, resource, row, options = {}) {
  const compiled = compilePredicate(text, resource, options.mode ?? 'DCF');
  return { ...compiled.evaluate(row, options), predicate: text, dependencies: compiled.dependencies ?? [] };
}

function scopeCompleteness(snapshot, name, resource, account) {
  const value = snapshot.completeness?.[name];
  if (typeof value === 'string') return value;
  return valueAt(value, resource.id) ?? valueAt(value, resource.catalogId) ?? valueAt(value, account) ?? valueAt(value, resource.account);
}

// `uncertain` marks a range with a part whose rows cannot be determined at all (an unknown path or an
// unusable condition). It counts only parts that survive the combination, so an absorbed part never adds it.
function knownRange(status, evidence = [], text = { allow: 'TRUE', deny: 'FALSE', unknown: '?' }[status]) {
  return {
    text, evidence, fixed: status === 'allow' ? 'TRUE' : status === 'deny' ? 'FALSE' : undefined,
    uncertain: status !== 'allow' && status !== 'deny', evaluate: () => decision(status, evidence),
  };
}

function ranges(operator, parts) {
  if (parts.length === 1) return parts[0];
  const neutral = operator === 'AND' ? 'TRUE' : 'FALSE';
  const absorbing = operator === 'AND' ? 'FALSE' : 'TRUE';
  const live = parts.filter(part => part.fixed !== neutral);
  const literals = [...new Set(live.map(part => part.text))];
  const fixed = parts.some(part => part.fixed === absorbing) ? absorbing : !literals.length ? neutral : undefined;
  const text = fixed ?? (literals.length > 1 ? literals.map(value => `(${value})`).join(` ${operator} `) : literals[0] ?? neutral);
  return {
    text, fixed, uncertain: fixed === undefined && live.some(part => part.uncertain),
    evidence: uniqueEvidence(parts.flatMap(part => part.evidence)),
    evaluate: (row, options) => combine(operator, parts.map(part => part.evaluate(row, options))),
  };
}

function predicateRange(text, resource, mode, extra, recordId, request) {
  const compiled = compilePredicate(text, resource, mode, recordId);
  return {
    text,
    // A condition that cannot be used, needs an observation for every row, or depends on a request-level fact
    // the request does not carry leaves its rows undetermined, with or without sample rows.
    uncertain: compiled.status !== 'allow' || compiled.needs?.observation === true || missingRequestFact(compiled.needs, request),
    evidence: [...extra, ...compiled.evidence],
    evaluate(row, options) {
      const matching = Array.isArray(options.predicateResults) ? options.predicateResults.filter(record =>
        record?.resourceId === resource.id && record.principalId === options.principalId &&
        record.mode === mode && record.predicate === text && record.sampleIndex === options.sampleIndex) : [];
      const observed = matching?.length === 1 ? matching[0] : undefined;
      const result = compiled.evaluate(row, { ...options, observed });
      return decision(result.status, [...extra, ...result.evidence]);
    },
  };
}

function attachmentScope(attachment, principal, entry, snapshot, context, expressions, resources) {
  const resource = entry.resource;
  const owner = attachment.account;
  const scope = attachment.scope;
  const selector = attachment.selector;
  if (attachment.effective === false || attachment.revoked || (owner && ![principal.account, resource.account].includes(owner))) return 'deny';
  const checks = [];
  if (!owner) checks.push('unknown');
  if (scope?.type === 'default') checks.push('allow');
  else if (scope?.type === 'account') checks.push(scope.id ? scope.id === principal.account ? 'allow' : 'deny' : 'unknown');
  else if (scope?.type === 'principal') checks.push(scope.id ? [principal.id, principal.arn, principal.roleId, principal.roleArn].includes(scope.id) ? 'allow' : 'deny' : 'unknown');
  else if (scope?.type === 'group') {
    const group = snapshot.principals?.find(candidate => candidate.id === scope.id);
    const integrated = context.integration ?? principal.integration;
    const mapped = context.identityMapped ?? principal.identityMapped;
    if (group?.type === 'iamGroup' || group?.groupType === 'iam' || integrated === false || mapped === false || context.identityPropagation === false) checks.push('deny');
    else if (!Array.isArray(principal.groups)) checks.push('unknown');
    else if (!principal.groups.includes(scope.id)) checks.push('deny');
    else if (['quick', 'identityCenter'].includes(principal.type) && (integrated !== true || mapped !== true)) checks.push('unknown');
    else checks.push('allow');
  } else checks.push('unknown');
  if (selector?.type === 'named') checks.push(selector.resourceId ? selector.resourceId === resource.id ? 'allow' : 'deny' : 'unknown');
  else if (selector?.type === 'allTables') {
    checks.push(selector.databaseId ? selector.databaseId === resource.parentId ? 'allow' : 'deny' : 'unknown');
  } else if (selector?.type === 'tagPolicy') {
    const saved = expressions.get(selector.expressionId);
    if (!tagPolicyScope(selector, saved, resource, resources, resource.catalogId)
        || (selector.resourceType && selector.resourceType !== 'table')) return 'deny';
    const expression = selector.expression ?? savedExpression(saved);
    const tags = entry.tags ?? resource.tags;
    if (!isTagExpression(expression) || !isLfTags(tags)) checks.push('unknown');
    else {
      const missing = ['partial', 'unknown'].includes(scopeCompleteness(snapshot, 'tags', resource, owner)) ? 'unknown' : 'deny';
      checks.push(...tagChecks(normalizeTags(expression), normalizeTags(tags)).map(status => status === 'unknown' ? missing : status));
    }
  } else checks.push('unknown');
  if (attachment.condition) {
    if (principal.type === 'identityCenter') return 'deny';
    const condition = attachment.condition;
    const observed = Array.isArray(context.attachmentMatches) ? context.attachmentMatches.filter(record => record?.attachmentId === attachment.id &&
      record.principalId === principal.id && record.resourceId === resource.id && record.id) : [];
    if (observed.length > 1) checks.push('unknown');
    else if (['allow', 'deny'].includes(observed[0]?.status)) checks.push(observed[0].status);
    else if (condition.tags && Object.keys(condition.tags).length) {
      checks.push(...Object.entries(condition.tags).map(([key, candidates]) => matchRequestAttribute(principal, context, key, candidates)));
    } else checks.push('unknown');
  }
  if (attachment.shareId) {
    const share = snapshot.shares?.find(item => item.id === attachment.shareId);
    if (!share) checks.push(scopeCompleteness(snapshot, 'shares', resource, owner) === 'complete' ? 'deny' : 'unknown');
    else checks.push(evaluateShare(share, resource, principal.account, {
      associated: entry.share?.associatedShareIds?.includes(share.id),
    }).status);
  }
  return checks.includes('deny') ? 'deny' : checks.includes('unknown') ? 'unknown' : 'allow';
}

export function validateAttachmentColumns(policy, resource, { lateBound = false } = {}) {
  if (!Array.isArray(policy?.attachmentColumns) || !Array.isArray(resource?.columns)) {
    return { status: 'unknown', kind: 'missingEvidence', ...msg('row.attachmentSchemaMissing') };
  }
  for (const item of policy.attachmentColumns) {
    if (!item || typeof item.name !== 'string' || item.name.length > MAX_MATCH_LENGTH) {
      return { status: 'unknown', ...msg('row.attachmentColumnNameInvalid') };
    }
    let parts = item.path;
    if (!Array.isArray(parts)) {
      try {
        parts = tokenStream(item.name, 'RLS').filter(token => token !== '.').map(token => token.replace(/^"|"$/g, '').replaceAll('""', '"'));
      } catch (error) {
        if (!(error instanceof PredicateIssue)) throw error;
        return { status: 'unknown', ...error.diagnostic };
      }
    }
    if (!parts.length || parts.some(part => typeof part !== 'string')) return { status: 'unknown', ...msg('row.attachmentPathInvalid') };
    const matches = resolveColumns(resource, parts);
    if (!matches.length) return { status: 'deny', ...msg('row.attachmentColumnMissing', { column: item.name }) };
    if (matches.length > 1) return { status: 'unknown', ...msg('row.attachmentColumnAmbiguous', { column: item.name }) };
    const expected = describeType(item.type, 'RLS');
    const actual = describeType(matches[0].type, 'RLS');
    if (!expected || !actual) return { status: 'unknown', ...msg('row.attachmentColumnTypeUnknown', { column: item.name }) };
    if (JSON.stringify(expected) !== JSON.stringify(actual)) return {
      status: lateBound ? 'unknown' : 'deny', ...msg('row.attachmentColumnTypeMismatch', { column: item.name }),
    };
  }
  return { status: 'allow' };
}

function attachedPolicy(snapshot, resource, attachment, request) {
  const policy = snapshot.rlsPolicies?.find(candidate => candidate.id === attachment.policyId);
  const records = [resource.id, attachment.id, attachment.policyId, attachment.shareId, ...(policy?.referenceTableIds ?? [])].filter(Boolean);
  const note = (diagnostic, kind = 'documented', extra = []) =>
    evidence('rls:policy', 'R9', diagnostic, RLS_LIMITS, kind, [...new Set([...records, ...extra])]);
  if (!policy) return knownRange('unknown', [note(msg('row.policyMissing'), 'missingEvidence')]);
  if (policy.status === 'INVALID') return knownRange('deny', [note(msg('row.policyInvalid'))]);
  for (const id of policy.referenceTableIds ?? []) {
    const reference = snapshot.resources?.find(item => item.id === id);
    const deleted = deletedGlueObject(snapshot, reference);
    if (deleted || (!reference && scopeCompleteness(snapshot, 'resources', resource, attachment.account) === 'complete')) {
      return knownRange('deny', [note(msg('row.referenceDeleted', { table: id, deleted: deleted?.id ?? id }),
        'documented', deleted ? [deleted.id] : [])]);
    }
    if (!reference || reference.lifecycle === 'unknown') {
      return knownRange('unknown', [note(msg('row.referenceLifecycleUnknown', { table: id }), 'missingEvidence')], policy.predicate);
    }
  }
  if (policy.status !== 'VALID') return knownRange('unknown', [note(msg('row.policyStatusMissing'), 'missingEvidence')], policy.predicate);
  const compiled = compilePredicate(policy.predicate, resource, 'RLS');
  if (compiled.hasSubquery && !policy.referenceTableIds?.length) {
    return knownRange('unknown', [note(msg('row.referenceIdsMissing'), 'missingEvidence')], policy.predicate);
  }
  const schema = validateAttachmentColumns(policy, resource, { lateBound: attachment.selector?.type !== 'named' });
  if (schema.status !== 'allow') {
    return knownRange(schema.status, [note(msg(schema.code, schema.params), schema.kind)], schema.status === 'unknown' ? policy.predicate : undefined);
  }
  const active = evidence('rls:active', 'R9', msg('row.attachmentActive', { attachment: attachment.id }), RLS_ABOUT, 'documented', records);
  return predicateRange(policy.predicate, resource, 'RLS', [active], policy.id, request);
}

function applicableRls(snapshot, principal, entry, context, expressions, resources) {
  const resource = entry.resource;
  if (resource.type !== 'table') return { status: 'absent' };
  const crossAccount = resource.account !== principal.account;
  const groups = { local: [], producer: [], consumer: [], direct: [] };
  const possible = { local: [], producer: [], consumer: [], direct: [] };
  for (const attachment of snapshot.rlsAttachments ?? []) {
    const status = attachmentScope(attachment, principal, entry, snapshot, context, expressions, resources);
    if (status === 'deny') continue;
    const route = !crossAccount ? 'local' : attachment.account === principal.account ? 'consumer'
      : attachment.scope?.type === 'principal' ? 'direct' : 'producer';
    if (status === 'allow') groups[route].push(attachedPolicy(snapshot, resource, attachment, { principal, context }));
    else possible[route].push(knownRange('unknown', [
      evidence('rls:scope', 'R9', msg('row.attachmentScopeUnknown', { attachment: attachment.id }),
        RLS_ABOUT, 'missingEvidence', [resource.id, attachment.id]),
    ]));
  }
  const accounts = crossAccount ? [['producer', resource.account], ['consumer', principal.account]] : [['local', resource.account]];
  for (const [side, account] of accounts) {
    if (scopeCompleteness(snapshot, 'rlsAttachments', resource, account) === 'complete') continue;
    const incomplete = knownRange('unknown', [
      evidence('rls:attachments-incomplete', 'R9', msg('row.attachmentsIncomplete', { account }),
        crossAccount ? CROSS_RLS : RLS_ABOUT, 'missingEvidence', [resource.id]),
    ]);
    possible[side].push(incomplete);
    if (side === 'producer') possible.direct.push(incomplete);
  }
  const rowRange = side => groups[side].length || possible[side].length ? ranges('OR', [...groups[side], ...possible[side]]) : undefined;
  if (!crossAccount) return { status: groups.local.length ? 'active' : possible.local.length ? 'unknown' : 'absent', range: rowRange('local') };
  const direct = rowRange('direct');
  const both = [rowRange('producer'), rowRange('consumer')].filter(Boolean);
  const combined = (spans, diagnostic) => ranges('AND', [knownRange('allow', [
    evidence('rls:combined', 'R9', diagnostic, CROSS_RLS, 'documented', [resource.id]),
  ]), ...spans]);
  if (groups.direct.length) return {
    status: 'active', range: combined([direct], msg('row.producerDirectAttachment')),
  };
  const status = groups.producer.length || groups.consumer.length ? 'active'
    : direct || both.length ? 'unknown' : 'absent';
  if (direct) {
    const detail = evidence('rls:direct-precedence', 'R9', msg('row.producerDirectAttachmentUnknown'),
      CROSS_RLS, 'missingEvidence', [resource.id]);
    return { status, range: knownRange('unknown', uniqueEvidence([detail, ...direct.evidence, ...both.flatMap(range => range.evidence)])) };
  }
  return { status, range: both.length ? combined(both, msg('row.crossAccountPolicyComposition')) : undefined };
}

function mixCrossAccount(dcf, rls, resource) {
  const note = evidence('rls:mixed-dcf', 'R9', msg('row.crossAccountDcfCompositionUnknown'), CROSS_RLS, 'unmodeled', [resource.id]);
  const evidenceList = uniqueEvidence([note, ...dcf.evidence, ...rls.evidence]);
  return {
    text: `DCF (${dcf.text}) / RLS (${rls.text})`,
    uncertain: dcf.fixed === undefined || dcf.fixed !== rls.fixed,
    evidence: evidenceList,
    evaluate(row, options) {
      const a = dcf.evaluate(row, options);
      const b = rls.evaluate(row, options);
      return decision(a.status === b.status ? a.status : 'unknown', uniqueEvidence([note, ...a.evidence, ...b.evidence]));
    },
  };
}

export function isOrdinaryAthenaView(resource) {
  return resource?.type === 'view' && ['athena', 'invoker', 'athenaInvoker'].includes(resource.viewType);
}

function viewRange(resource, request) {
  if (!isOrdinaryAthenaView(resource)) return undefined;
  const note = evidence('view:rows', 'R9',
    msg(resource.viewPredicate || resource.viewRangeKnown ? 'row.athenaViewRangeKnown' : 'row.athenaViewRangeUnknown'),
    ATHENA_VIEW, resource.viewPredicate || resource.viewRangeKnown ? 'documented' : 'missingEvidence', [resource.id]);
  if (resource.viewPredicate) return predicateRange(resource.viewPredicate, resource, 'RLS', [note], undefined, request);
  return knownRange(resource.viewRangeKnown === true ? 'allow' : 'unknown', [note]);
}

export function buildRows(snapshot, principal, entry, query = {}, { ignoreDcf = false, expressions, resources } = {}) {
  const resource = entry.resource;
  const context = query.context ?? {};
  const crossAccount = principal.account !== resource.account;
  const select = entry.select ?? [];
  const bypass = !crossAccount && select.some(path => path.super && path.status === 'allow' && !path.predicates?.length);
  resources ??= new Map((snapshot.resources ?? []).map(item => [item.id, item]));
  const catalogId = Object.hasOwn(entry, 'catalogId') ? entry.catalogId
    : catalogIdFor(resource, resources);
  const rlsEntry = catalogId === resource.catalogId ? entry : { ...entry, resource: { ...resource, catalogId } };
  const rls = bypass ? { status: 'absent' } : applicableRls(snapshot, principal, rlsEntry, context, expressions ?? savedExpressionRecords(snapshot), resources);
  const view = viewRange(resource, { principal, context });
  const missing = typeof entry.missing === 'string' ? decision(entry.missing) : entry.missing ?? decision('unknown');
  const prepared = select.map(path => {
    const predicates = ignoreDcf ? [] : path.predicates ?? [];
    const base = predicates.length ? ranges('AND', predicates.map((text, index) =>
      predicateRange(text, resource, 'DCF', path.evidence ?? [], path.predicateSources?.[index], { principal, context })))
      : knownRange('allow', path.evidence);
    let effective = base;
    if (rls.range) {
      if (!predicates.length) effective = ranges('AND', [base, rls.range]);
      else if (!crossAccount) effective = ranges('OR', [base, rls.range]);
      else effective = mixCrossAccount(base, rls.range, resource);
    }
    const scoped = view ? ranges('AND', [effective, view]) : effective;
    return {
      ...path,
      range: path.status === 'allow' ? scoped : ranges('AND', [scoped, knownRange(path.status, path.evidence)]),
    };
  });
  const allColumns = resource.columns ?? [];
  const definitions = allColumns.map(column => {
    const paths = prepared.filter(path => path.columns.includes(column.name));
    const status = combine('OR', paths.length ? [...paths, missing] : [missing]).status;
    const unknown = missing.status === 'unknown' ? [knownRange('unknown', missing.evidence)] : [];
    const range = ranges('OR', [...paths.map(path => path.range), ...unknown, ...(!paths.length && !unknown.length ? [knownRange('deny', missing.evidence)] : [])]);
    // rowRange: whether the rows this column is visible on are known, or partly undetermined.
    return [column.name, { status, predicate: range.text, evidence: range.evidence, rowRange: range.uncertain ? 'uncertain' : 'known' }, range];
  });
  const samples = (valueAt(snapshot.samples, resource.id) ?? []).map((row, index) => ({
    index,
    cells: Object.fromEntries(definitions.map(([name, , range]) => [
      name, range.evaluate(row, { ...context, principal, principalId: principal.id, sampleIndex: index, column: name }),
    ])),
  }));
  return {
    columns: Object.fromEntries(definitions.map(([name, result]) => [name, result])),
    samples,
    rls: { status: rls.status, predicate: rls.range?.text, evidence: rls.range?.evidence ?? [] },
    evidence: uniqueEvidence(definitions.flatMap(([, column]) => column.evidence)),
  };
}
