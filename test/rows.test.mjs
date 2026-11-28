import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGrants } from '../site/grants.mjs';
import { buildRows, evaluatePredicate, isBoundedColumnType, validateAttachmentColumns, validatePredicate } from '../site/rows.mjs';

const table = {
  id: 't', type: 'table', account: 'A', parentId: 'd',
  columns: [
    { name: 'id', type: 'int' }, { name: 'total', type: 'bigint' },
    { name: 'amount', type: 'decimal(38,18)' }, { name: 'region', type: 'string' },
    { name: 'dept', type: 'string' }, { name: 'year', type: 'int', partitionKey: true },
    { name: 'customer', type: 'struct' }, { name: 'customer.address', path: ['customer', 'address'], type: 'string' },
  ],
};
const local = { id: 'p', account: 'A', type: 'iamRole' };
const foreign = { ...local, account: 'B' };
const rows = [
  { id: 1, region: 'US', dept: 'sales' }, { id: 2, region: 'US', dept: 'finance' },
  { id: 3, region: 'JP', dept: 'sales' }, { id: 4, region: 'JP', dept: 'finance' },
  { id: 5, region: 'DE', dept: 'hr' },
];
const record = id => ({ id, rule: 'R1', message: id });
const path = (id, columns, ...predicates) => ({ columns, predicates, status: 'allow', evidence: [record(id)] });
const scenario = (select, { principal = local, resource = table, policies = [], attachments = [], samples = rows,
  resources = [resource], complete = 'complete', tags, query = {}, grantStatus = 'deny', internalOptions } = {}) =>
  buildRows({
    resources, principals: [principal], rlsPolicies: policies, rlsAttachments: attachments, samples: { [resource.id]: samples },
    completeness: { rlsAttachments: complete, resources: 'complete' },
  }, principal, { resource, tags, select, missing: { status: grantStatus, evidence: [] } }, query, internalOptions);
const statuses = (result, column = 'id') => result.samples.map(sample => sample.cells[column].status);
const policy = (id, predicate, names = ['region'], rest = {}) => ({
  id, status: 'VALID', predicate, attachmentColumns: names.map(name => ({ name, type: 'string' })), ...rest,
});
const attachment = (id, policyId, account, scope, idInScope) => ({
  id, policyId, account, scope: { type: scope, id: idInScope }, selector: { type: 'named', resourceId: 't' },
});

test('T07, T08, T09 SELECT paths union by column and preserve each grant', () => {
  const base = [path('us-id', ['id'], "region = 'US'"), path('jp-total', ['total'], "region = 'JP'")];
  const result = scenario(base);
  assert.deepEqual(statuses(result), ['allow', 'allow', 'deny', 'deny', 'deny']);
  assert.deepEqual(statuses(result, 'total'), ['deny', 'deny', 'allow', 'allow', 'deny']);
  assert.equal(result.columns.amount.status, 'deny');
  assert.equal(result.columns.id.predicate, "region = 'US'");
  assert.deepEqual(result.samples[0].cells.id.evidence.filter(x => x.rule === 'R1').map(x => x.id), ['us-id']);
  assert.deepEqual(statuses(scenario([...base, path('group-jp', ['id'], "region = 'JP'")])), ['allow', 'allow', 'allow', 'allow', 'deny']);
  assert.deepEqual(statuses(scenario([...base, path('all-id', ['id'])])), rows.map(() => 'allow'));
  assert.deepEqual(statuses(scenario([path('exclude-secret', ['id', 'total'])])), rows.map(() => 'allow'));
});

test('T10 DCF validates comparisons, partition semantics, schema and unsupported targets', () => {
  const evaluate = (text, row) => evaluatePredicate(text, table, row).status;
  const clause = "region = 'US' AND amount BETWEEN 10 AND 20";
  assert.equal(evaluate(clause, { region: 'US', amount: '10' }), 'allow');
  assert.equal(evaluate(clause, { region: 'us', amount: '10' }), 'deny');
  assert.equal(evaluate(clause, { region: 'US', amount: null }), 'deny');
  assert.equal(evaluate('year > 2010', { year: 2011 }), 'allow');
  assert.equal(evaluate('year > 2010', { year: 2010 }), 'deny');
  assert.equal(evaluate('"customer"."address" LIKE \'a_b%\'', { customer: { address: 'aXb' } }), 'allow');
  assert.equal(evaluate("region NOT IN ('JP', 'DE')", { region: 'US' }), 'allow');
  assert.equal(evaluate("NOT (region = 'US' OR year < 2010)", { region: null, year: 2011 }), 'deny');
  for (const invalid of ['year IS NULL', 'year IS NOT NULL', "year.extra = 'x'", 'id = year', "UPPER(region) = 'US'", 'x'.repeat(2048)]) {
    const validation = validatePredicate(invalid, table);
    assert.equal(validation.status, 'deny', invalid);
    assert.equal(validation.evidence[0].rule, 'R4');
    assert.match(validation.evidence[0].sources[0].url, /partiql/);
  }
  assert.equal(validatePredicate("region = 'US'", { ...table, type: 'view' }).status, 'deny');
  assert.equal(validatePredicate("region = 'US'", { ...table, type: 'tableLink' }).status, 'deny');
});

test('T42 precise numeric literals and samples retain every integer and decimal digit', () => {
  for (const mode of ['DCF', 'RLS']) {
    for (const [column, first, second] of [
      ['id', 7, 8], ['total', '9007199254740992', '9007199254740993'],
      ['amount', '12345678901234567890.123456789012345678', '12345678901234567890.123456789012345679'],
    ]) {
      const text = `${column} = ${first}`;
      const evaluate = (predicate, row) => evaluatePredicate(predicate, table, row, { mode });
      const matched = evaluate(text, { [column]: first });
      assert.equal(matched.status, 'allow', text);
      assert.equal(matched.predicate, text);
      assert.equal(evaluate(text, { [column]: second }).status, 'deny', text);
      assert.equal(evaluate(text, { [column]: null }).status, 'deny', text);
      assert.equal(evaluate(`${column} IS NULL`, { [column]: null }).status, 'allow');
      assert.equal(evaluate(text, {}).status, 'unknown', text);
      if (typeof first === 'string') assert.equal(evaluate(text, { [column]: Number(first) }).status, 'unknown', text);
    }
    assert.equal(evaluatePredicate('total = 9223372036854775807', table, { total: '9223372036854775808' }, { mode }).status, 'unknown');
    assert.equal(evaluatePredicate('amount = 10.1', table, { amount: '10.1000' }, { mode }).status, 'allow');
  }
  const fraction = { ...table, columns: [{ name: 'fraction', type: 'decimal(38,38)' }] };
  assert.equal(evaluatePredicate('fraction = 1', fraction, { fraction: '0.00' }, { mode: 'RLS' }).status, 'unknown');
});

test('T23 local RLS default/explicit and DCF union only within granted columns', () => {
  const policies = [policy('us', "region = 'US'"), policy('jp', "region = 'JP'")];
  const explicit = attachment('explicit', 'jp', 'A', 'principal', 'p');
  const both = [attachment('baseline', 'us', 'A', 'default'), explicit];
  const permitted = ['allow', 'allow', 'allow', 'allow', 'deny'];
  assert.deepEqual(statuses(scenario([path('select', ['id'])], { policies, attachments: both })), permitted);
  const combined = scenario([path('dcf', ['id'], "region = 'US'")], { policies, attachments: [explicit] });
  assert.deepEqual(statuses(combined), permitted);
  assert.equal(combined.columns.total.status, 'deny');
  assert.ok(combined.columns.id.evidence.some(item => item.records?.includes('explicit')));
  assert.deepEqual(statuses(scenario([], { policies, attachments: both })), rows.map(() => 'deny'));
});

test('T26 actual table ALL bypasses local RLS; ordinary and downgraded SELECT remain filtered', () => {
  const policies = [policy('us', "region = 'US'")];
  const attachments = [attachment('baseline', 'us', 'A', 'default')];
  const all = path('all', table.columns.map(column => column.name));
  const filtered = ['allow', 'allow', 'deny', 'deny', 'deny'];
  assert.deepEqual(statuses(scenario([{ ...all, super: true }], { policies, attachments })), rows.map(() => 'allow'));
  assert.deepEqual(statuses(scenario([all], { policies, attachments })), filtered);
  assert.deepEqual(statuses(scenario([path('downgraded-all', ['id'])], { policies, attachments })), filtered);
});

test('T34 cross-account RLS intersects each side’s OR; producer direct attachment is authoritative', () => {
  const select = [path('cascade-select', ['id'])];
  const policies = [policy('us', "region = 'US'"), policy('jp', "region = 'JP'"),
    policy('sales', "dept = 'sales'", ['dept']), policy('finance', "dept = 'finance'", ['dept'])];
  const producerUs = attachment('a-b-us', 'us', 'A', 'account', 'B');
  const producerJp = attachment('a-b-jp', 'jp', 'A', 'account', 'B');
  const consumerSales = attachment('b-p-sales', 'sales', 'B', 'principal', 'p');
  const consumerFinance = attachment('b-p-finance', 'finance', 'B', 'principal', 'p');
  const direct = attachment('a-p-us', 'us', 'A', 'principal', 'p');
  const run = (attachments, paths = select) => scenario(paths, { principal: foreign, policies, attachments });
  assert.deepEqual(statuses(run([producerUs, consumerSales])), ['allow', 'deny', 'deny', 'deny', 'deny']);
  assert.deepEqual(statuses(run([producerUs, producerJp, consumerSales, consumerFinance])), ['allow', 'allow', 'allow', 'allow', 'deny']);
  const overridden = run([producerUs, producerJp, consumerSales, direct], [...select, { ...path('direct-select', ['id']), super: true }]);
  assert.deepEqual(statuses(overridden), ['allow', 'allow', 'deny', 'deny', 'deny']);
  assert.ok(overridden.columns.id.evidence.some(evidence => evidence.records?.includes('a-p-us')));
  const mixed = run([producerUs], [path('cascade-dcf', ['id'], "region = 'JP'")]);
  assert.equal(mixed.samples[0].cells.id.status, 'unknown');
  assert.ok(mixed.samples[0].cells.id.evidence.some(evidence => evidence.kind === 'unmodeled'));
});

test('T35 RLS binds case-sensitive attributes without substitution and supports column comparisons and UTC date', () => {
  const resource = { ...table, columns: [...table.columns, { name: '${context.iam.department}', type: 'string' }, { name: 'day', type: 'date' }] };
  const text = 'dept = ${context.iam.department}';
  const evaluate = (predicate, row, options = {}) => evaluatePredicate(predicate, resource, row, { mode: 'RLS', ...options });
  const attributes = { 'context.iam.department': 'sales' };
  assert.equal(evaluate(text, rows[0], { attributes }).status, 'allow');
  assert.equal(evaluate(text, rows[1], { attributes }).status, 'deny');
  assert.equal(evaluate(text, rows[0], { attributes: { 'context.iam.department': null } }).status, 'deny');
  assert.equal(evaluate(text, rows[0]).status, 'unknown');
  assert.equal(evaluate('dept = "\${context.iam.department}"', { dept: 'sales', '${context.iam.department}': 'sales' }).status, 'allow');
  assert.equal(evaluate("dept = '${context.iam.department}'", { dept: '${context.iam.department}' }, { attributes }).status, 'allow');
  assert.equal(evaluate("UPPER(DEPT) = 'SALES' AND id + 1 = 2", rows[0]).status, 'allow');
  assert.equal(evaluate('dept = region', { dept: 'US', region: 'US' }).status, 'allow');
  assert.equal(validatePredicate('dept = region', table).status, 'deny');
  assert.equal(evaluate('day = CURRENT_DATE', { day: '2026-11-27' }, { requestTime: '2026-11-28T00:30:00+09:00' }).status, 'allow');
  assert.equal(evaluate('day = CURRENT_DATE', { day: '2026-11-27' }).status, 'unknown');
  const subquery = 'EXISTS (SELECT 1 FROM security.entitlements e WHERE e.region = region)';
  const unavailable = evaluate(subquery, rows[0]);
  assert.equal(unavailable.status, 'unknown');
  assert.equal(unavailable.predicate, subquery);
  assert.ok(unavailable.evidence.some(item => item.kind === 'unmodeled'));
});

test('T43 RLS references bind stable IDs and restore only from an observed successful binding', () => {
  const policies = [policy('bound', "region = 'US'", ['region'], { referenceTableIds: ['r1'], bindingVersion: 'first' })];
  const attachments = [attachment('baseline', 'bound', 'A', 'default')];
  const select = [path('select', ['id'])];
  const first = { ...table, id: 'r1', name: 'entitlements' };
  const second = { ...first, id: 'r2' };
  const run = (resources, bound = policies) => scenario(select, { resources, policies: bound, attachments });
  assert.equal(run([table, first]).samples[0].cells.id.status, 'allow');
  assert.equal(run([table, { ...first, lifecycle: 'deleted' }]).samples[0].cells.id.status, 'deny');
  const overwritten = run([table, second]);
  assert.equal(overwritten.samples[0].cells.id.status, 'deny');
  assert.ok(overwritten.columns.id.evidence.some(item => item.records?.includes('r1')));
  assert.equal(run([table, second], [{ ...policies[0], referenceTableIds: ['r2'], bindingVersion: 'second' }]).samples[0].cells.id.status, 'allow');
  assert.equal(run([table, first], [{ ...policies[0], status: 'unknown' }]).samples[0].cells.id.status, 'unknown');
});

test('T44 ordinary Athena view rows use its own known projection or filter and never the bottom DCF', () => {
  const base = [path('base-dcf', ['id'], "region = 'US'")];
  const select = [path('view-select', ['id'])];
  const view = { ...table, id: 'v', type: 'view', viewType: 'athena', viewRangeKnown: true };
  assert.equal(scenario(base).samples[2].cells.id.status, 'deny');
  assert.equal(scenario(base, { internalOptions: { ignoreDcf: true } }).samples[2].cells.id.status, 'allow');
  assert.equal(scenario(select, { resource: view }).samples[2].cells.id.status, 'allow');
  assert.equal(scenario(select, { resource: { ...view, viewRangeKnown: undefined } }).samples[2].cells.id.status, 'unknown');
  assert.equal(scenario(select, { resource: { ...view, viewPredicate: "region = 'US'" } }).samples[2].cells.id.status, 'deny');
  assert.equal(scenario(select, { resource: { ...view, viewType: 'invoker', viewPredicate: "region = 'US'" } }).samples[2].cells.id.status, 'deny');
});

test('T25 partial snapshots and missing sample fields stay uncertain only when relevant', () => {
  const select = [path('select', ['id'], "region = 'US'")];
  assert.deepEqual(statuses(scenario(select, { complete: 'partial' })), ['allow', 'allow', 'unknown', 'unknown', 'unknown']);
  assert.deepEqual(statuses(scenario(select, { grantStatus: 'unknown' })), ['allow', 'allow', 'unknown', 'unknown', 'unknown']);
  assert.deepEqual(statuses(scenario([], { complete: 'partial' })), rows.map(() => 'deny'));
  assert.equal(evaluatePredicate("region = 'US' OR id = 0", table, { region: 'US' }).status, 'allow');
  assert.equal(evaluatePredicate("region = 'US' AND id = 0", table, { region: 'JP' }).status, 'deny');
});

test('R9 tag, wildcard, group and condition attachments require a matching scope and schema', () => {
  const policies = [policy('us', "region = 'US'"), policy('missing-col', "absent = 'x'", ['absent'])];
  const group = { ...local, groups: ['g'], integration: true };
  const conditional = {
    ...attachment('tagged', 'us', 'A', 'group', 'g'),
    selector: { type: 'tagPolicy', expression: { Dept: ['SALES'] } },
    condition: { tags: { level: ['read'] } },
  };
  const tags = { dept: 'sales' };
  const run = (attachments, changes = {}) => scenario([path('select', ['id'])], { policies, tags, attachments, principal: group, ...changes });
  assert.deepEqual(statuses(run([conditional], { query: { context: { attributes: { 'context.iam.level': 'read' } } } })), ['allow', 'allow', 'deny', 'deny', 'deny']);
  assert.ok(statuses(run([conditional], { query: { context: { attributes: { 'context.iam.level': 'write' } } } })).every(status => status === 'allow'));
  assert.ok(statuses(run([conditional])).every(status => status === 'unknown'));
  const missingColumn = { ...attachment('wildcard', 'missing-col', 'A', 'default'), selector: { type: 'allTables', databaseId: 'd' } };
  assert.ok(statuses(run([missingColumn])).every(status => status === 'deny'));
});

test('T10, T35 quoted nested paths, NULL checks and arithmetic preserve declared types', () => {
  const nested = { ...table, columns: table.columns.map(({ path, ...column }) => path ? { ...column, nestedPath: path } : column) };
  assert.equal(evaluatePredicate("customer.address = 'NY'", nested, { customer: { address: 'NY' } }).status, 'allow');
  assert.equal(validatePredicate('NOT (true AND id = 1)', table).status, 'deny');
  assert.equal(validatePredicate('id = NULL', table, { mode: 'RLS' }).status, 'deny');
  assert.equal(evaluatePredicate("(id + 1) = '2'", table, { id: 1 }, { mode: 'RLS' }).status, 'unknown');
  assert.equal(evaluatePredicate("(id = 1) = true", table, { id: 1 }, { mode: 'RLS' }).status, 'allow');
  assert.equal(evaluatePredicate("(id = 1) IS NULL", table, {}, { mode: 'RLS' }).status, 'unknown');
  assert.equal(evaluatePredicate("(id = 1) IS NULL", table, { id: null }, { mode: 'RLS' }).status, 'allow');
  assert.equal(evaluatePredicate('total = 9007199254740993e0', table, { total: '9007199254740993' }, { mode: 'RLS' }).status, 'unknown');
  const floatTable = { ...table, columns: [{ name: 'x', type: 'float' }, { name: 'y', type: 'double' }] };
  assert.equal(evaluatePredicate('x = 0.1 AND y = 0.1', floatTable, { x: 0.10000000149011612, y: 0.1 }).status, 'allow');
});

test('T35, T43 reference and dynamic dependencies are retained for externally observed RLS predicates', () => {
  const subquery = 'EXISTS (SELECT 1 FROM security.entitlements e WHERE e.department = ${context.iam.department})';
  const unevaluated = evaluatePredicate(subquery, table, rows[0], { mode: 'RLS' });
  assert.ok(unevaluated.dependencies.includes('security.entitlements'));
  assert.ok(unevaluated.dependencies.includes('context.iam.department'));
  const policies = [policy('ref', subquery, [], { referenceTableIds: ['r'] })];
  const attachments = [attachment('ref-attachment', 'ref', 'A', 'default')];
  const sources = [{ ...table, id: 'r' }, table];
  const traced = scenario([path('select', ['id'])], {
    policies, attachments, resources: sources,
    query: { context: { predicateResults: [
      { id: 'trusted', principalId: 'p', resourceId: 't', mode: 'RLS', predicate: subquery, sampleIndex: 0, status: 'allow' },
      { id: 'other', principalId: 'q', resourceId: 't', mode: 'RLS', predicate: subquery, sampleIndex: 1, status: 'allow' },
    ] } },
  });
  assert.equal(traced.samples[0].cells.id.status, 'allow');
  assert.ok(traced.samples[0].cells.id.evidence.some(item => item.records?.includes('trusted')));
  assert.equal(traced.samples[1].cells.id.status, 'unknown');
});

test('T34 stale/partial share evidence does not manufacture a direct override', () => {
  const select = [path('cascade-select', ['id'])];
  const policies = [policy('us', "region = 'US'"), policy('sales', "dept = 'sales'", ['dept'])];
  const direct = { ...attachment('direct', 'us', 'A', 'principal', 'p'), shareId: 's' };
  const consumer = attachment('consumer', 'sales', 'B', 'principal', 'p');
  const run = shares => buildRows({
    resources: [table], rlsPolicies: policies, rlsAttachments: [direct, consumer], shares,
    samples: { t: rows }, completeness: { rlsAttachments: 'complete', shares: 'complete' },
  }, foreign, { resource: table, select, missing: { status: 'deny', evidence: [] } });
  const accepted = run([{ id: 's', status: 'accepted', producerAccount: 'A', consumerAccount: 'B', resourceId: 't' }]);
  assert.deepEqual(statuses(accepted), ['allow', 'allow', 'deny', 'deny', 'deny']);
  assert.ok(accepted.columns.id.evidence.some(item => item.sources?.some(source => source.url.includes('rls-policies-cross-account'))));
  for (const shares of [[], [{ id: 's', status: 'pending' }], [{ id: 's', status: 'accepted', available: false }]]) {
    assert.deepEqual(statuses(run(shares)), ['allow', 'deny', 'allow', 'deny', 'deny']);
  }
  const unscoped = run([{ id: 's', status: 'accepted', producerAccount: 'A', consumerAccount: 'B' }]);
  assert.deepEqual(statuses(unscoped), rows.map(() => 'unknown'));
});

test('T10 rejects DCF predicates on tables containing unsupported types or reserved names', () => {
  for (const column of [{ name: 'entries', type: 'array<string>' }, { name: 'oid', type: 'bigint' }]) {
    const resource = { ...table, columns: [...table.columns, column] };
    assert.equal(validatePredicate("region = 'US'", resource).status, 'deny', column.name);
  }
});

test('T23 conditions use exact attributes; an unobserved FALSE policy keeps its uncertainty', () => {
  const conditional = { ...attachment('conditional', 'deactivated', 'A', 'principal', 'p'), condition: { tags: { level: ['*'] } } };
  const select = [path('select', ['id'])];
  const policies = [policy('deactivated', 'FALSE', [], { status: 'unknown' })];
  const run = (level, attachments = [conditional]) => scenario(select, { policies, attachments, query: { context: { attributes: { iam: { level } } } } });
  assert.ok(statuses(run('read')).every(status => status === 'allow'));
  const result = run('*');
  assert.ok(statuses(result).every(status => status === 'unknown'));
  assert.equal(result.columns.id.predicate, 'FALSE');
  assert.ok(result.columns.id.evidence.some(item => item.kind === 'missingEvidence'));
});

test('u106#5 P2-1 a share for another table cannot authorize a producer RLS override', () => {
  const policies = [policy('all', 'TRUE', []), policy('sales', "dept = 'sales'", ['dept'])];
  const direct = { ...attachment('direct', 'all', 'A', 'principal', 'p'), shareId: 's' };
  const consumer = attachment('consumer', 'sales', 'B', 'principal', 'p');
  const run = resourceIds => buildRows({
    resources: [table], rlsPolicies: policies, rlsAttachments: [direct, consumer],
    shares: [{ id: 's', resourceIds, status: 'accepted', producerAccount: 'A', consumerAccount: 'B' }],
    samples: { t: rows }, completeness: { rlsAttachments: 'complete', shares: 'complete' },
  }, foreign, { resource: table, select: [path('select', ['id'])], missing: { status: 'deny', evidence: [] } });
  assert.deepEqual(statuses(run(['other'])), ['allow', 'deny', 'allow', 'deny', 'deny']);
  assert.deepEqual(statuses(run(['t', 'other'])), rows.map(() => 'allow'));
});

test('u106#5 P2-1 an active named grant establishes an unscoped share for RLS', () => {
  const share = { id: 'share', status: 'accepted', producerAccount: 'A', consumerAccount: 'B' };
  const grant = { id: 'grant', principalId: 'p', permissions: ['SELECT'], effective: true,
    shareId: share.id, selector: { type: 'named', resourceId: 't' } };
  const snapshot = {
    resources: [table], principals: [foreign], grants: [grant], shares: [share],
    rlsPolicies: [policy('us', "region = 'US'")],
    rlsAttachments: [{ ...attachment('direct', 'us', 'A', 'principal', 'p'), shareId: share.id }],
    samples: { t: rows }, completeness: { grants: 'complete', rlsAttachments: 'complete', shares: 'complete' },
  };
  const run = () => buildRows(snapshot, foreign, buildGrants(snapshot, foreign).get('t'));
  assert.deepEqual(statuses(run()), ['allow', 'allow', 'deny', 'deny', 'deny']);
  delete grant.shareId;
  assert.deepEqual(statuses(run()), rows.map(() => 'unknown'));
});

test('u106#5 P2-8 every RLS FROM and JOIN must have a resolvable reference', () => {
  const validate = predicate => validatePredicate(predicate, table, { mode: 'RLS' });
  const known = validate('EXISTS (SELECT 1 FROM da.t a JOIN da.second b ON b.id=a.id WHERE EXISTS (SELECT 1 FROM dc.third))');
  assert.equal(known.status, 'allow');
  assert.deepEqual(known.referenceTables, [['da', 't'], ['da', 'second'], ['dc', 'third']]);
  assert.equal(known.referencesResolved, true);
  const quoted = validate('EXISTS (SELECT EXTRACT(YEAR FROM a.day) FROM "da.with.dot"."t" a INNER JOIN db.second b ON a.id = b.id)');
  assert.deepEqual(quoted.referenceTables, [['da.with.dot', 't'], ['db', 'second']]);
  assert.equal(quoted.referencesResolved, true);
  assert.equal(validate('EXISTS (SELECT 1 FROM da.t JOIN unqualified b ON b.id = da.t.id)').status, 'deny');
  const derived = validate('EXISTS (SELECT 1 FROM da.t JOIN VALUES(1) b ON b.id = da.t.id)');
  assert.equal(derived.status, 'unknown');
  assert.equal(derived.referencesResolved, false);
});

test('u106#5 P2-9 direct RLS attachment rejects known column or type mismatch', () => {
  const policy = type => ({ attachmentColumns: [{ name: 'id', type }] });
  const check = (object, target = table) => validateAttachmentColumns(object, target).status;
  assert.equal(check(policy('integer')), 'allow');
  assert.equal(check(policy('bigint')), 'deny');
  assert.equal(check(policy('struct')), 'unknown');
  assert.equal(check({ attachmentColumns: [{ name: 'no_such_column', type: 'string' }] }), 'deny');
  assert.equal(check(policy('int'), { ...table, columns: undefined }), 'unknown');
});

test('u106#6 P2-2 row string matching limits excessive operands and preserves SQL wildcards and trimming', () => {
  assert.equal(evaluatePredicate("region LIKE 'A%'", table, { region: 'A'.repeat(4097) }).status, 'unknown');
  const wildcard = "region LIKE '%" + 'A'.repeat(1024) + "B'";
  const expensive = evaluatePredicate(wildcard, table, { region: 'A'.repeat(4096) });
  assert.equal(expensive.status, 'unknown');
  assert.ok(expensive.evidence.some(item => item.kind === 'inputLimit'));
  assert.equal(evaluatePredicate('region LIKE \'A_%DE\'', table, { region: 'A😀BYDE' }).status, 'allow');
  assert.equal(evaluatePredicate('region LIKE \'A_%DE\'', table, { region: 'ADE' }).status, 'deny');
  const char = { ...table, columns: [{ name: 'region', type: 'char(2)' }] };
  assert.equal(evaluatePredicate("region = 'US'", char, { region: 'US    ' }).status, 'allow');
  assert.equal(evaluatePredicate("TRIM(region) = 'US'", table, { region: '  US  ' }, { mode: 'RLS' }).status, 'allow');
});

test('u106#6 P2-3 bounds recursive types for predicates and RLS attachment schema', () => {
  const nestedType = depth => 'array<'.repeat(depth) + 'int' + '>'.repeat(depth);
  assert.equal(isBoundedColumnType(nestedType(16)), true);
  assert.equal(isBoundedColumnType(nestedType(17)), false);
  assert.equal(isBoundedColumnType('x'.repeat(513)), false);
  const type = nestedType(200);
  const resource = { ...table, columns: [{ name: 'id', type }] };
  assert.equal(validatePredicate('id IS NULL', resource, { mode: 'RLS' }).status, 'unknown');
  assert.equal(validateAttachmentColumns({ attachmentColumns: resource.columns }, resource).status, 'unknown');
});

test('u106#7 P2-3 RLS reference binding checks the object and its Glue ancestors', () => {
  const predicate = 'EXISTS (SELECT 1 FROM db.ref)';
  const policies = [policy('bound', predicate, [], { referenceTableIds: ['r'] })];
  const attachments = [attachment('attachment', 'bound', 'A', 'default')];
  const reference = { ...table, id: 'r', name: 'ref', parentId: 'db' };
  const database = { id: 'db', account: 'A', name: 'db', type: 'database' };
  const query = { context: { predicateResults: [
    { id: 'old-allow', principalId: 'p', resourceId: 't', mode: 'RLS', predicate, sampleIndex: 0, status: 'allow' },
  ] } };
  const run = (r, db) => scenario([path('select', ['id'])], {
    resources: [table, r, db], policies, attachments, query,
  }).samples[0].cells.id.status;
  assert.equal(run(reference, database), 'allow');
  assert.equal(run({ ...reference, status: 'deleted' }, database), 'deny');
  assert.equal(run(reference, { ...database, mappingStatus: 'deleted' }), 'deny');
  assert.equal(run({ ...reference, sourceStatus: 'deleted' }, database), 'allow');
});

test('u106#7 P2-4 RLS condition and predicate share effective request and principal attributes', () => {
  const predicate = 'dept = ${context.iam.department}';
  const conditional = { ...attachment('condition', 'dept', 'A', 'default'), condition: { tags: { department: ['sales'] } } };
  const query = context => ({ context });
  const principal = { ...local, tags: { department: 'finance' }, sessionTags: { department: 'sales' } };
  const run = (context, p = principal, attachments = [conditional]) => scenario([path('select', ['id'])], {
    policies: [policy('dept', predicate, ['dept'])], attachments, principal: p, query: query(context),
  });
  const expected = ['allow', 'deny', 'allow', 'deny', 'deny'];
  assert.deepEqual(statuses(run({})), expected);
  assert.deepEqual(statuses(run({ attributes: { 'context.iam.department': 'sales' } }, local)), expected);
  assert.deepEqual(statuses(run({ attributes: { context: { iam: { department: 'sales' } } } }, local)), expected);
  const defaultAttachment = [attachment('default', 'dept', 'A', 'default')];
  assert.deepEqual(statuses(run({ attributesComplete: true }, local, defaultAttachment)), rows.map(() => 'deny'));
  assert.deepEqual(statuses(run({ attributesComplete: false }, local, defaultAttachment)), rows.map(() => 'unknown'));
  assert.deepEqual(statuses(run({ attributes: { department: null } }, principal, defaultAttachment)), rows.map(() => 'deny'));
});

test('u106#19 predicate issues preserve a stable code and the original token', () => {
  const result = validatePredicate('region =', table);
  assert.equal(result.status, 'deny');
  assert.equal(result.evidence[0].code, 'row.missingOperand');
  assert.deepEqual(result.evidence[0].params, {});
  const unknown = validatePredicate('example_name = 1', table).evidence[0];
  assert.equal(unknown.code, 'row.unknownColumn');
  assert.deepEqual(unknown.params, { column: 'example_name' });
  assert.equal(Object.hasOwn(unknown, 'message'), false);
  assert.notEqual(unknown.id, validatePredicate('example_other = 1', table).evidence[0].id);
  const runtime = evaluatePredicate("region = 'US'", table, {}).evidence.find(item => item.code === 'row.sampleColumnMissing');
  assert.deepEqual(runtime?.params, { column: 'region' });
});

test('u106#19 RLS attachment validation and evaluation expose locale-neutral reasons', () => {
  const missing = policy('policy', 'TRUE', ['missing']);
  const attachmentDecision = validateAttachmentColumns(missing, table);
  assert.deepEqual(attachmentDecision, { status: 'deny', code: 'row.attachmentColumnMissing', params: { column: 'missing' } });
  const row = scenario([path('select', ['id'])], {
    policies: [missing], attachments: [attachment('attachment', missing.id, local.account, 'default')],
  });
  assert.deepEqual(statuses(row), rows.map(() => 'deny'));
  assert.ok(row.columns.id.evidence.some(item => item.code === attachmentDecision.code && item.params.column === 'missing' && !Object.hasOwn(item, 'message')));
});
