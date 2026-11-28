import { MAX_MATCH_LENGTH, trimSpaces, wildcardMatch } from './matching.mjs';
import { lookupRequestAttribute } from './request-attributes.mjs';
import { deletedGlueObject, evaluateShare } from './resource-facts.mjs';
import { isLfTags, isTagExpression, savedExpression } from './lf-tag-input.mjs';
import { evidenceId, recordIds } from './evidence.mjs';

const LF = 'https://docs.aws.amazon.com/lake-formation/latest/dg/';
const DCF = LF + 'partiql-support.html';
const DCF_LIMITS = LF + 'data-filtering-notes.html';
const RLS = LF + 'rls-policies-sql-support.html';
const RLS_ABOUT = LF + 'rls-policies-about.html';
const RLS_LIMITS = LF + 'rls-policies-limitations.html';
const CROSS_RLS = LF + 'rls-policies-cross-account.html';
const ATHENA_VIEW = 'https://docs.aws.amazon.com/athena/latest/ug/lf-athena-limitations.html';

function evidence(id, rule, message, url, kind = 'documented', records = []) {
  const ids = recordIds(records);
  return { id: evidenceId(id, ids, rule, message, url, kind), rule, message, records: ids, sources: [{ url }], kind };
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
  constructor(message, kind = 'invalidInput') {
    super(message);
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
    if (!match) throw new PredicateIssue(`不支持的条件字符，位置 ${offset + 1}`);
    const value = match[0];
    offset = pattern.lastIndex;
    if (/^\s/.test(value)) continue;
    if (value.startsWith('--') || value.startsWith('/*')) {
      if (mode !== 'RLS') throw new PredicateIssue('DCF 条件不支持 SQL 注释');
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
    const unresolved = () => {
      referenceIssue ??= new PredicateIssue('无法解析 RLS 子查询引用表的完整范围', 'unmodeled');
    };
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i].toUpperCase();
      const scope = scopes.at(-1);
      if (token === '(') {
        const query = tokens[i + 1]?.toUpperCase() === 'SELECT';
        scopes.push({ query, from: false, source: false });
        hasSubquery ||= query;
      } else if (token === ')' && scopes.length > 1) {
        if (scope.query && !scope.source) unresolved();
        scopes.pop();
      } else if (tokens[i].startsWith('${') && RLS_DYNAMIC.test(tokens[i].slice(2, -1))) {
        dependencies.add(tokens[i].slice(2, -1));
      } else if (scope.query && fromEnd.has(token)) {
        scope.from = false;
        if (['UNION', 'EXCEPT', 'INTERSECT'].includes(token)) unresolved();
      } else if (scope.query && (token === 'FROM' || token === 'JOIN' || token === ',' && scope.from)) {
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
          referenceIssue = new PredicateIssue('RLS 子查询引用表必须使用限定名');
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
    if (!accept(value)) throw new PredicateIssue(`条件缺少 ${value}`);
  }
  function nested(parse) {
    if (++nesting > 64) throw new PredicateIssue('条件嵌套超过模拟器上限', 'unmodeled');
    const value = parse();
    nesting--;
    return value;
  }
  function skipGroup() {
    let depth = 1;
    while (depth && index < tokens.length) {
      const token = pop();
      if (token === '(') depth++;
      if (token === ')') depth--;
    }
    if (depth) throw new PredicateIssue('条件缺少右括号');
  }
  function subquery() {
    if (mode !== 'RLS') throw new PredicateIssue('DCF 条件不支持子查询');
    expect('SELECT');
    // shortcut: query dependencies only; evaluate with engine evidence until reference-table execution is modeled.
    skipGroup();
    return { kind: 'unsupported', detail: 'RLS 引用表子查询需要已观测的样本求值' };
  }
  function identifier(token) {
    if (token?.startsWith('"')) return { name: token.slice(1, -1).replaceAll('""', '"'), quoted: true };
    if (!token || !/^[A-Za-z_]\w*$/.test(token) || KEYWORDS.has(token.toUpperCase())) {
      throw new PredicateIssue(`无效的列引用 ${token ?? '（缺失）'}`);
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
      if (!value?.startsWith("'")) throw new PredicateIssue(`${type} 字面量需要字符串`);
      return { kind: 'literal', value: value.slice(1, -1), type };
    }
    const token = pop();
    if (!token) throw new PredicateIssue('条件缺少操作数');
    if (/^\d|^\.\d/.test(token)) return { kind: 'number', raw: token };
    if (token.startsWith("'")) return { kind: 'literal', value: token.slice(1, -1).replaceAll("''", "'") };
    if (token.startsWith('${')) {
      const key = token.slice(2, -1);
      if (mode !== 'RLS' || !RLS_DYNAMIC.test(key)) throw new PredicateIssue('无效的动态属性');
      dependencies.add(key);
      return { kind: 'attribute', key };
    }
    if (accept('(')) {
      const fn = token.toUpperCase();
      if (mode !== 'RLS') throw new PredicateIssue('DCF 条件不支持函数');
      if (!RLS_FUNCTIONS.has(fn)) throw new PredicateIssue(`RLS 不支持函数 ${token}`);
      if (!['UPPER', 'LOWER', 'LENGTH', 'TRIM'].includes(fn) || (fn === 'TRIM' && ['BOTH', 'LEADING', 'TRAILING'].includes(peek()))) {
        // shortcut: defer complex builtin functions until their result types and coercions are modeled.
        skipGroup();
        return { kind: 'unsupported', detail: `RLS 函数 ${fn} 需要已观测的样本求值` };
      }
      const arg = nested(or);
      expect(')');
      return { kind: 'function', fn, arg };
    }
    const path = [identifier(token)];
    while (accept('.')) path.push(identifier(pop()));
    if (path.length > 5) throw new PredicateIssue('嵌套字段路径超过五级');
    const matches = resolveColumns(resource, path.map(part => part.name), path.map(part => mode === 'DCF' && part.quoted));
    if (!Array.isArray(resource.columns)) throw new PredicateIssue('表的列定义尚未采集', 'missingEvidence');
    if (matches.length !== 1) throw new PredicateIssue(`${matches.length ? '列路径歧义' : '未知列'} ${path.map(part => part.name).join('.')}`);
    const column = matches[0];
    const top = resolveColumns(resource, [path[0].name], [mode === 'DCF' && path[0].quoted])[0];
    if (mode === 'DCF' && path.length > 1 && top?.partitionKey) throw new PredicateIssue('DCF 条件不能引用分区列的嵌套字段');
    if (mode === 'DCF' && path.some(part => DCF_RESTRICTED.has(part.name.toLowerCase()))) throw new PredicateIssue('DCF 条件引用了保留列名');
    if (column.type && !isBoundedColumnType(column.type)) {
      throw new PredicateIssue(`列 ${column.name} 的 Glue 类型格式或长度超限`, 'inputLimit');
    }
    const type = describeType(column.type, mode);
    if (!type) throw new PredicateIssue(`列 ${column.name} 的 Glue 类型 ${column.type ?? '（缺失）'} 未受支持`, column.type ? 'invalidInput' : 'missingEvidence');
    dependencies.add(column.name);
    return { kind: 'column', column, type };
  }
  function signed() {
    if (peek() !== '-' && peek() !== '+') return atom();
    const sign = pop();
    const arg = atom();
    if (arg.kind === 'number') return { ...arg, raw: sign + arg.raw };
    if (mode !== 'RLS' || sign !== '-') throw new PredicateIssue('无效的一元数值运算');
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
      if (mode === 'DCF' && left.column?.partitionKey) throw new PredicateIssue('DCF 的 IS [NOT] NULL 不适用于分区列');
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
        if (mode !== 'RLS') throw new PredicateIssue('DCF 的 IN 需要文字列表');
        node = { kind: 'contains', left, right: value() };
      } else if (peek() === 'SELECT') node = subquery();
      else {
        const list = [value()];
        while (accept(',')) list.push(value());
        expect(')');
        node = { kind: 'in', left, list };
      }
    } else if (accept('LIKE')) node = { kind: 'compare', op: 'LIKE', left, right: value() };
    else if (!negated && comparisonOps.has(peek())) node = { kind: 'compare', op: pop(), left, right: value() };
    else if (negated) throw new PredicateIssue('NOT 后需跟 BETWEEN、IN 或 LIKE');
    else return left;
    return negated ? { kind: 'not', arg: node } : node;
  }
  const not = () => accept('NOT') ? { kind: 'not', arg: nested(not) } : compare();
  const and = () => chain(not, ['AND'], 'logic');
  const or = () => chain(and, ['OR'], 'logic');
  const tree = or();
  if (index !== tokens.length) throw new PredicateIssue(`条件含有多余的输入 ${tokens[index]}`);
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
  if (!parts) throw new PredicateIssue('精确数值需要十进制文本');
  const integer = (parts[2] ?? '').replace(/^0+/, '');
  const decimal = parts[3] ?? parts[4] ?? '';
  if (integer.length + decimal.length > 38) throw new PredicateIssue('精确数值超过 38 位', 'unmodeled');
  if (type && (integer.length > type.precision - type.scale || decimal.length > type.scale)) {
    throw new PredicateIssue('数值超出 Glue 列的精度或小数位');
  }
  const value = BigInt(parts[1] + (integer + decimal || '0'));
  if (type?.bits) {
    const signBit = 1n << BigInt(type.bits - 1);
    if (value < -signBit || value >= signBit) throw new PredicateIssue('整数超出 Glue 列范围');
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
    throw new PredicateIssue('可比较的字符串超过长度上限', 'inputLimit');
  }
  if (type.kind === 'exact') {
    if (sample && (typeof raw !== type.wire || (type.wire === 'number' && !Number.isSafeInteger(raw)))) {
      throw new PredicateIssue(`精确类型样本需要 ${type.wire === 'string' ? '十进制 JSON 字符串' : '安全的 JSON 整数'}`);
    }
    return exact(String(raw), type);
  }
  if (type.kind === 'float') {
    if (sample && typeof raw !== 'number') throw new PredicateIssue('近似数值列需要 JSON number');
    const value = type.single ? Math.fround(Number(raw)) : Number(raw);
    if (!Number.isFinite(value)) throw new PredicateIssue('浮点数超出列范围');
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
  if (['binary', 'varbinary', 'timestamptz'].includes(type.kind)) throw new PredicateIssue(`尚未模拟 ${type.kind} 值`, 'unmodeled');
  throw new PredicateIssue(`值与列类型 ${type.kind} 不兼容`);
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
    throw new PredicateIssue('精确数值转为近似类型时会失去精度', 'unmodeled');
  }
  return approximate;
}

function commonExact(left, right) {
  const scale = Math.max(left.scale, right.scale);
  const integer = Math.max(left.precision - left.scale, right.precision - right.scale);
  if (integer + scale > 38) throw new PredicateIssue('数值对齐后超过 38 位', 'unmodeled');
  return [left.value * 10n ** BigInt(scale - left.scale), right.value * 10n ** BigInt(scale - right.scale), scale];
}

function evaluateComparison(op, a, b) {
  if (typeof a === 'number') a = a === TRUE ? true : a === FALSE ? false : a === NULL ? null : undefined;
  if (typeof b === 'number') b = b === TRUE ? true : b === FALSE ? false : b === NULL ? null : undefined;
  if (a === undefined || b === undefined) return MAYBE;
  if (a === null || b === null) return NULL;
  const kind = value => value.kind ?? typeof value;
  const numeric = value => ['exact', 'float'].includes(value.kind);
  if (kind(a) !== kind(b) && !(numeric(a) && numeric(b))) throw new PredicateIssue('条件比较的操作数类型不兼容');
  if (op === 'LIKE') {
    const match = wildcardMatch(a.value, b.value, '%', '_');
    if (match === undefined) throw new PredicateIssue('LIKE 匹配超过工作量上限', 'inputLimit');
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
const functionType = { UPPER: 'string', LOWER: 'string', LENGTH: 'string', TRIM: 'string' };

function compileTree(node, mode, expected) {
  const compile = (child, type) => compileTree(child, mode, type);
  const numeric = type => ['exact', 'float'].includes(type?.kind);
  const literal = (type, run) => ({ type, run, constant: true });
  function checkComparison(left, right, op) {
    const a = left.type?.kind;
    const b = right.type?.kind;
    if ([a, b].some(kind => !kind || kind === 'null')) return;
    if (op === 'LIKE' && (a !== 'string' || b !== 'string')) throw new PredicateIssue('LIKE 必须比较字符串');
    if (a !== b && !(mode === 'RLS' && numeric(left.type) && numeric(right.type))) throw new PredicateIssue('条件比较的操作数类型不兼容');
    if (['array', 'void'].includes(a) || (a === 'boolean' && !['=', '!=', '<>'].includes(op))) {
      throw new PredicateIssue('此类型不支持该比较运算');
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
      throw new PredicateIssue('DCF 条件必须是列与常量的比较');
    }
    const compiled = compile(child);
    if (compiled.type && !['boolean', 'null'].includes(compiled.type.kind)) throw new PredicateIssue('逻辑操作数不是布尔条件');
    return state => {
      const result = condition(compiled.run(state));
      return result === undefined ? MAYBE : result;
    };
  }
  switch (node.kind) {
    case 'column':
      return {
        type: node.type,
        run: state => read(state, `样本缺少列 ${node.column.name}`, () => {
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
        run: state => read(state, '尚未采集请求时点，无法确定 UTC CURRENT_DATE', () => {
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
        run: state => read(state, `动态属性 ${node.key} 尚未采集`, () => {
          const attribute = lookupRequestAttribute(state.principal, state, node.key);
          if (attribute.status === 'uncollected') return undefined;
          return scalar(attribute.status === 'absent' ? null : attribute.value, simpleType('string'));
        }),
      };
    case 'unsupported':
      return { run: state => read(state, '', () => { throw new PredicateIssue(node.detail, 'unmodeled'); }) };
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
      if (mode === 'DCF' && node.left.kind !== 'column') throw new PredicateIssue('DCF 的 IS [NOT] NULL 需要列名');
      return { type: simpleType('boolean'), run: state => {
        const value = left.run(state);
        if (value === undefined) return MAYBE;
        if (typeof value === 'number' && (value & NULL) && value !== NULL) return TRUE | FALSE;
        return (value === null || value === NULL) !== node.negated;
      } };
    }
    case 'in': {
      if (node.left.kind !== 'column') throw new PredicateIssue('IN 列表的左侧需要列名');
      const left = compile(node.left);
      const list = node.list.map(item => compile(item, left.type));
      for (const member of list) {
        if (!member.constant) throw new PredicateIssue('IN 列表需要常量或动态属性');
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
      if (right.type?.kind !== 'array' || !left.constant) throw new PredicateIssue('数组 IN 需要文字、属性及数组列');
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
      if (mode === 'DCF' && (node.left.kind !== 'column' || !right.constant)) throw new PredicateIssue('DCF 只能比较列与常量');
      if (mode === 'RLS' && (left.type?.kind === 'null' || right.type?.kind === 'null')) throw new PredicateIssue('RLS 比较 NULL 需使用 IS NULL');
      checkComparison(left, right, node.op);
      return { type: simpleType('boolean'), run: state => read(state, '', () => evaluateComparison(node.op, left.run(state), right.run(state))) };
    }
    case 'arithmetic': {
      const left = compile(node.left);
      const right = compile(node.right);
      if (![left, right].every(arg => !arg.type || numeric(arg.type) || arg.type.kind === 'null')) throw new PredicateIssue('算术运算需要数值');
      const float = [left, right].some(arg => arg.type?.kind === 'float');
      return {
        type: simpleType(float ? 'float' : 'exact'),
        run: state => read(state, '', () => {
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
          if (precision > 38) throw new PredicateIssue('RLS 算术结果超过 38 位', 'unmodeled');
          return { kind: 'exact', precision, scale: aligned, value };
        }),
      };
    }
    case 'function': {
      const arg = compile(node.arg);
      if (arg.type && arg.type.kind !== 'null' && (functionType[node.fn] ? arg.type.kind !== 'string' : !numeric(arg.type))) {
        throw new PredicateIssue(`函数 ${node.fn} 的参数类型不兼容`);
      }
      const returnsString = ['UPPER', 'LOWER', 'TRIM'].includes(node.fn);
      const type = returnsString ? simpleType('string') : node.fn === 'LENGTH' ? describeType('int', mode) : arg.type;
      return {
        type,
        run: state => {
          const value = arg.run(state);
          if (value === undefined || value === null) return value;
          const textFunctions = { UPPER: s => s.toUpperCase(), LOWER: s => s.toLowerCase(), TRIM: s => trimSpaces(s, true) };
          if (returnsString) return scalar(textFunctions[node.fn](value.value), type);
          if (node.fn === 'LENGTH') return scalar([...value.value].length, type);
          const zero = value.kind === 'exact' ? 0n : 0;
          return { ...value, value: node.fn === 'NEGATE' || value.value < zero ? -value.value : value.value };
        },
      };
    }
  }
}

function compilePredicate(text, resource, mode) {
  const rule = mode === 'RLS' ? 'R9' : 'R4';
  const url = mode === 'RLS' ? RLS : DCF;
  const report = (message, kind, source = url) => evidence(`predicate:${rule}:${resource.id ?? ''}:${message}`, rule, message, source, kind, [resource.id].filter(Boolean));
  let parsed;
  try {
    if (typeof text !== 'string' || !text.trim()) throw new PredicateIssue('缺少条件表达式', 'missingEvidence');
    const limit = mode === 'RLS' ? 2048 : 2047;
    if ([...text].length > limit) throw new PredicateIssue(`条件长度超过 ${limit} 字符`);
    if (mode === 'DCF' && resource.type && resource.type !== 'table') throw new PredicateIssue('DCF 的目标必须是底表');
    if (mode === 'DCF') {
      for (const column of resource.columns ?? []) {
        if (columnPath(column).some(part => DCF_RESTRICTED.has(part.toLowerCase()))) {
          const error = new PredicateIssue(`DCF 目标表包含保留列名 ${column.name}`);
          error.source = DCF_LIMITS;
          throw error;
        }
        if (!column.type) throw new PredicateIssue(`列 ${column.name} 的 Glue 类型尚未采集`, 'missingEvidence');
        if (!isBoundedColumnType(column.type)) throw new PredicateIssue(`列 ${column.name} 的 Glue 类型格式或长度超限`, 'inputLimit');
        if (!describeType(column.type, mode) && !/^struct(?:\s*<.*>)?$/i.test(column.type)) {
          throw new PredicateIssue(`DCF 目标表的 Glue 类型 ${column.type} 未受支持`);
        }
      }
    }
    parsed = parsePredicate(text, resource, mode);
    if (parsed.referenceIssue) throw parsed.referenceIssue;
    const compiled = compileTree(parsed.tree, mode);
    if (compiled.type && !['boolean', 'null'].includes(compiled.type.kind)) throw new PredicateIssue('行条件必须产生布尔值');
    if (mode === 'DCF' && !['logic', 'not', 'compare', 'nullTest', 'in'].includes(parsed.tree.kind)) {
      throw new PredicateIssue('DCF 条件必须是列与常量的比较');
    }
    return {
      ...parsed, status: 'allow', evidence: [],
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
        const issueEvidence = state.issues.map(issue => report(issue.message || '输入证据不完整', issue.kind));
        const observed = options.observed;
        if (status === 'unknown' && state.issues.length && state.issues.every(issue => issue.kind === 'unmodeled') &&
            observed?.id && ['allow', 'deny'].includes(observed.status)) {
          return decision(observed.status, [...issueEvidence, evidence(`sample:${observed.id}`, rule, '采用已观测的样本求值', url, 'observed', [observed.id])]);
        }
        return decision(status, uniqueEvidence([report(status === 'allow' ? '样本符合行条件' : status === 'deny' ? '样本行条件不为 TRUE' : '样本行条件待定'), ...issueEvidence]));
      },
    };
  } catch (error) {
    if (!(error instanceof PredicateIssue)) throw error;
    const items = [report(error.message, error.kind, error.source)];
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

function knownRange(status, evidence = [], text = { allow: 'TRUE', deny: 'FALSE', unknown: '?' }[status]) {
  return { text, evidence, fixed: status === 'allow' ? 'TRUE' : status === 'deny' ? 'FALSE' : undefined, evaluate: () => decision(status, evidence) };
}

function ranges(operator, parts) {
  if (parts.length === 1) return parts[0];
  const neutral = operator === 'AND' ? 'TRUE' : 'FALSE';
  const absorbing = operator === 'AND' ? 'FALSE' : 'TRUE';
  const literals = [...new Set(parts.filter(part => part.fixed !== neutral).map(part => part.text))];
  const fixed = parts.some(part => part.fixed === absorbing) ? absorbing : !literals.length ? neutral : undefined;
  const text = fixed ?? (literals.length > 1 ? literals.map(value => `(${value})`).join(` ${operator} `) : literals[0] ?? neutral);
  return {
    text, fixed,
    evidence: uniqueEvidence(parts.flatMap(part => part.evidence)),
    evaluate: (row, options) => combine(operator, parts.map(part => part.evaluate(row, options))),
  };
}

function predicateRange(text, resource, mode, extra) {
  const compiled = compilePredicate(text, resource, mode);
  return {
    text,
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

function tagMatch(expression, tags, normalize = value => value, wildcard = false) {
  if (!expression || typeof expression !== 'object' || Array.isArray(expression)) return ['unknown'];
  const actual = new Map(Object.entries(tags ?? {}).map(([key, value]) => [normalize(key), value]));
  return Object.entries(expression).map(([key, wanted]) => {
    if (!Array.isArray(wanted) || !wanted.every(item => typeof item === 'string')) return 'unknown';
    const value = actual.get(normalize(key));
    if (value === undefined) return 'unknown';
    if (value === null) return 'deny';
    const values = Array.isArray(value) ? value : [value];
    const comparable = values.filter(item => typeof item === 'string').map(normalize);
    return wanted.some(item => comparable.length && (wildcard && item === '*' || comparable.includes(normalize(item)))) ? 'allow' : 'deny';
  });
}

function attachmentScope(attachment, principal, entry, snapshot, context) {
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
    if ((selector.catalogId && selector.catalogId !== resource.catalogId) || (selector.resourceType && selector.resourceType !== 'table')) return 'deny';
    const saved = snapshot.expressions?.find(expression => expression.id === selector.expressionId)
      ?? snapshot.resources?.find(item => item.type === 'lfTagExpression' && item.id === selector.expressionId);
    const expression = selector.expression ?? savedExpression(saved);
    const tags = entry.tags ?? resource.tags;
    if (!isTagExpression(expression) || !isLfTags(tags)) checks.push('unknown');
    else {
      const missing = ['partial', 'unknown'].includes(scopeCompleteness(snapshot, 'tags', resource, owner)) ? 'unknown' : 'deny';
      checks.push(...tagMatch(expression, tags, value => value.toLowerCase(), true).map(status => status === 'unknown' ? missing : status));
    }
  } else checks.push('unknown');
  if (attachment.condition) {
    if (principal.type === 'identityCenter') return 'deny';
    const condition = attachment.condition;
    const observed = Array.isArray(context.attachmentMatches) ? context.attachmentMatches.filter(record => record?.attachmentId === attachment.id &&
      record.principalId === principal.id && record.resourceId === resource.id && record.id) : [];
    if (observed.length > 1) checks.push('unknown');
    else if (['allow', 'deny'].includes(observed[0]?.status)) checks.push(observed[0].status);
    else if (condition.tags) {
      const values = Object.fromEntries(Object.keys(condition.tags).map(key => {
        const attribute = lookupRequestAttribute(principal, context, key);
        return [key, attribute.status === 'absent' ? null : attribute.value];
      }));
      checks.push(...tagMatch(condition.tags, values));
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
    return { status: 'unknown', message: '尚未采集 RLS 声明列或目标表 schema' };
  }
  for (const item of policy.attachmentColumns) {
    if (!item || typeof item.name !== 'string' || item.name.length > MAX_MATCH_LENGTH) {
      return { status: 'unknown', message: 'RLS 声明列名称缺失或超限' };
    }
    let parts = item.path;
    if (!Array.isArray(parts)) {
      try {
        parts = tokenStream(item.name, 'RLS').filter(token => token !== '.').map(token => token.replace(/^"|"$/g, '').replaceAll('""', '"'));
      } catch (error) {
        if (!(error instanceof PredicateIssue)) throw error;
        return { status: 'unknown', message: error.message };
      }
    }
    if (!parts.length || parts.some(part => typeof part !== 'string')) return { status: 'unknown', message: 'RLS 声明列路径无效' };
    const matches = resolveColumns(resource, parts);
    if (!matches.length) return { status: 'deny', message: `RLS 目标表缺少声明列 ${item.name}` };
    if (matches.length > 1) return { status: 'unknown', message: `RLS 声明列 ${item.name} 有歧义` };
    const expected = describeType(item.type, 'RLS');
    const actual = describeType(matches[0].type, 'RLS');
    if (!expected || !actual) return { status: 'unknown', message: `RLS 声明列 ${item.name} 的类型缺失或不受支持` };
    if (JSON.stringify(expected) !== JSON.stringify(actual)) return {
      status: lateBound ? 'unknown' : 'deny', message: `RLS 声明列 ${item.name} 与表列类型不一致`,
    };
  }
  return { status: 'allow' };
}

function attachedPolicy(snapshot, resource, attachment) {
  const policy = snapshot.rlsPolicies?.find(candidate => candidate.id === attachment.policyId);
  const records = [resource.id, attachment.id, attachment.policyId, attachment.shareId, ...(policy?.referenceTableIds ?? [])].filter(Boolean);
  const note = (message, kind = 'documented', extra = []) =>
    evidence(`rls:${attachment.id}:${message}`, 'R9', message, RLS_LIMITS, kind, [...new Set([...records, ...extra])]);
  if (!policy) return knownRange('unknown', [note('RLS 附件对应的策略尚未采集', 'missingEvidence')]);
  if (policy.status === 'INVALID') return knownRange('deny', [note('RLS 策略为 INVALID，按 FALSE 执行')]);
  for (const id of policy.referenceTableIds ?? []) {
    const reference = snapshot.resources?.find(item => item.id === id);
    const deleted = deletedGlueObject(snapshot, reference);
    if (deleted || (!reference && scopeCompleteness(snapshot, 'resources', resource, attachment.account) === 'complete')) {
      return knownRange('deny', [note(`RLS 绑定的引用表 ${id} 已随 ${deleted?.id ?? id} 删除，按 FALSE 执行`,
        'documented', deleted ? [deleted.id] : [])]);
    }
    if (!reference || reference.lifecycle === 'unknown') {
      return knownRange('unknown', [note(`RLS 引用表 ${id} 的身份或生命周期尚未采集`, 'missingEvidence')], policy.predicate);
    }
  }
  if (policy.status !== 'VALID') return knownRange('unknown', [note('RLS 策略状态尚未采集', 'missingEvidence')], policy.predicate);
  const compiled = compilePredicate(policy.predicate, resource, 'RLS');
  if (compiled.hasSubquery && !policy.referenceTableIds?.length) {
    return knownRange('unknown', [note('尚未采集子查询绑定的引用表 ID', 'missingEvidence')], policy.predicate);
  }
  const schema = validateAttachmentColumns(policy, resource, { lateBound: attachment.selector?.type !== 'named' });
  if (schema.status !== 'allow') return knownRange(schema.status, [note(schema.message)], schema.status === 'unknown' ? policy.predicate : undefined);
  const active = evidence(`rls:${attachment.id}:active`, 'R9', `RLS 附件 ${attachment.id} 生效`, RLS_ABOUT, 'documented', records);
  return predicateRange(policy.predicate, resource, 'RLS', [active]);
}

function applicableRls(snapshot, principal, entry, context) {
  const resource = entry.resource;
  if (resource.type !== 'table') return { status: 'absent' };
  const crossAccount = resource.account !== principal.account;
  const groups = { local: [], producer: [], consumer: [], direct: [] };
  const possible = { local: [], producer: [], consumer: [], direct: [] };
  for (const attachment of snapshot.rlsAttachments ?? []) {
    const status = attachmentScope(attachment, principal, entry, snapshot, context);
    if (status === 'deny') continue;
    const route = !crossAccount ? 'local' : attachment.account === principal.account ? 'consumer'
      : attachment.scope?.type === 'principal' ? 'direct' : 'producer';
    if (status === 'allow') groups[route].push(attachedPolicy(snapshot, resource, attachment));
    else possible[route].push(knownRange('unknown', [
      evidence(`rls:${attachment.id}:scope`, 'R9', `RLS 附件 ${attachment.id} 的适用范围待定`, RLS_ABOUT, 'missingEvidence', [resource.id, attachment.id]),
    ]));
  }
  const accounts = crossAccount ? [['producer', resource.account], ['consumer', principal.account]] : [['local', resource.account]];
  for (const [side, account] of accounts) {
    if (scopeCompleteness(snapshot, 'rlsAttachments', resource, account) === 'complete') continue;
    const incomplete = knownRange('unknown', [
      evidence(`rls:${resource.id}:${account}:missing`, 'R9', `账号 ${account} 的 RLS 附件快照不完整`, crossAccount ? CROSS_RLS : RLS_ABOUT, 'missingEvidence', [resource.id]),
    ]);
    possible[side].push(incomplete);
    if (side === 'producer') possible.direct.push(incomplete);
  }
  const rowRange = side => groups[side].length || possible[side].length ? ranges('OR', [...groups[side], ...possible[side]]) : undefined;
  if (!crossAccount) return { status: groups.local.length ? 'active' : possible.local.length ? 'unknown' : 'absent', range: rowRange('local') };
  const direct = rowRange('direct');
  const both = [rowRange('producer'), rowRange('consumer')].filter(Boolean);
  const combined = (spans, id, message) => ranges('AND', [knownRange('allow', [
    evidence(`rls:${resource.id}:${id}`, 'R9', message, CROSS_RLS, 'documented', [resource.id]),
  ]), ...spans]);
  if (groups.direct.length) return {
    status: 'active', range: combined([direct], 'direct', '生产方直接附给消费主体的 RLS 生效，账号级条件不参与合成'),
  };
  const status = groups.producer.length || groups.consumer.length ? 'active'
    : direct || both.length ? 'unknown' : 'absent';
  if (direct) {
    const detail = evidence(`rls:${resource.id}:direct-precedence`, 'R9',
      '无法确定生产方是否存在优先于账号条件的直挂附件', CROSS_RLS, 'missingEvidence', [resource.id]);
    return { status, range: knownRange('unknown', uniqueEvidence([detail, ...direct.evidence, ...both.flatMap(range => range.evidence)])) };
  }
  return { status, range: both.length ? combined(both, 'accounts', '账号内的 RLS 条件取并集，账号之间取交集') : undefined };
}

function mixCrossAccount(dcf, rls, resource) {
  const note = evidence(`rls:${resource.id}:mixed-dcf`, 'R9', '跨账号 DCF 与 RLS 的合成顺序未确定', CROSS_RLS, 'unmodeled', [resource.id]);
  const evidenceList = uniqueEvidence([note, ...dcf.evidence, ...rls.evidence]);
  return {
    text: `DCF (${dcf.text}) / RLS (${rls.text})`,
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

function viewRange(resource) {
  if (!isOrdinaryAthenaView(resource)) return undefined;
  const note = evidence(`view:${resource.id}:rows`, 'R9',
    resource.viewPredicate || resource.viewRangeKnown ? '使用已知的普通 Athena VIEW 自身行范围' : '普通 Athena VIEW 的行范围尚未采集',
    ATHENA_VIEW, resource.viewPredicate || resource.viewRangeKnown ? 'documented' : 'missingEvidence', [resource.id]);
  if (resource.viewPredicate) return predicateRange(resource.viewPredicate, resource, 'RLS', [note]);
  return knownRange(resource.viewRangeKnown === true ? 'allow' : 'unknown', [note]);
}

export function buildRows(snapshot, principal, entry, query = {}, { ignoreDcf = false } = {}) {
  const resource = entry.resource;
  const context = query.context ?? {};
  const crossAccount = principal.account !== resource.account;
  const select = entry.select ?? [];
  const bypass = !crossAccount && select.some(path => path.super && path.status === 'allow' && !path.predicates?.length);
  const rls = bypass ? { status: 'absent' } : applicableRls(snapshot, principal, entry, context);
  const view = viewRange(resource);
  const missing = typeof entry.missing === 'string' ? decision(entry.missing) : entry.missing ?? decision('unknown');
  const prepared = select.map(path => {
    const predicates = ignoreDcf ? [] : path.predicates ?? [];
    const base = predicates.length ? ranges('AND', predicates.map(text => predicateRange(text, resource, 'DCF', path.evidence ?? [])))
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
    return [column.name, { status, predicate: range.text, evidence: range.evidence }, range];
  });
  const samples = (valueAt(snapshot.samples, resource.id) ?? []).map((row, index) => ({
    index,
    cells: Object.fromEntries(definitions.map(([name, , range]) => [
      name, range.evaluate(row, { ...context, principal, principalId: principal.id, sampleIndex: index }),
    ])),
  }));
  return {
    columns: Object.fromEntries(definitions.map(([name, result]) => [name, result])),
    samples,
    rls: { status: rls.status, predicate: rls.range?.text, evidence: rls.range?.evidence ?? [] },
    evidence: uniqueEvidence(definitions.flatMap(([, column]) => column.evidence)),
  };
}
