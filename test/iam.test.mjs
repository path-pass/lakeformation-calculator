import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateIam, resourceArn } from '../site/iam.mjs';

const user = { id: 'P', type: 'iamUser', account: 'A', arn: 'arn:aws:iam::A:user/P' };
const request = { principalId: 'P', action: 's3:GetObject', resource: 'arn:aws:s3:::bucket/key', resourceAccount: 'A' };
const allow = { Effect: 'Allow', Action: '*', Resource: '*' };
const deny = { ...allow, Effect: 'Deny' };
const resourcePolicy = { ...allow, Principal: { AWS: user.arn } };
const snapshot = (records, principals = [user]) => ({
  principals,
  iam: records.map((record, i) => ({ id: 'iam-' + i, ...request, ...record })),
});
const local = (policies, extra) => evaluateIam(snapshot([{ policies, ...extra }]), request);

test('T19 organizational SCP requires Allow at every level and does not erase the LF result', () => {
  const scp = { applies: true, complete: true, levels: [[allow], [], [allow]] };
  assert.equal(local({ resource: [resourcePolicy], scp: { ...scp, levels: [[], [allow], [allow]] } }).status, 'deny');
  assert.equal(local({ resource: [resourcePolicy], scp }).status, 'deny');
  assert.equal(local({ resource: [resourcePolicy], scp: { ...scp, levels: [[allow], [allow], [allow]] } }).status, 'allow');
  assert.equal(local({ resource: [resourcePolicy], scp: { ...scp, complete: false } }).status, 'unknown');
  assert.equal(local({ identity: [allow], scp: { applies: true, levels: [[deny]] } }).evidence[0].kind, 'explicitDeny');
  assert.equal(local({ resource: [resourcePolicy], rcp: { applies: true, complete: true, levels: [[deny]] } }).status, 'deny');
  assert.equal(local({ resource: [resourcePolicy], rcp: { applies: true, complete: true, levels: [[]] } }).status, 'allow');
});

test('T20 cross-account request needs both identity and resource-side decisions for each ARN', () => {
  const cross = { ...request, resourceAccount: 'B' };
  const forAccountB = record => snapshot([{ ...record, resourceAccount: 'B' }]);
  assert.equal(evaluateIam(forAccountB({ policies: { identity: [allow] } }), cross).status, 'unknown');
  assert.equal(evaluateIam(forAccountB({ policies: { identity: [allow], resource: [] } }), cross).status, 'deny');
  assert.equal(evaluateIam(forAccountB({ policies: { identity: [allow], resource: [resourcePolicy] } }), cross).status, 'allow');
  assert.equal(evaluateIam(forAccountB({ status: 'allow' }), { ...cross, resource: 'arn:aws:s3:::bucket/other' }).status, 'unknown');
});

test('T25 unsupported conditions remain uncertain unless an applicable Deny wins', () => {
  const unsupported = { ...allow, Condition: { FutureOperator: { key: 'value' } } };
  assert.equal(local({ identity: [unsupported] }).status, 'unknown');
  assert.equal(local({ identity: [unsupported, deny] }).status, 'deny');
  const condition = { ...allow, Condition: { StringEquals: { 'aws:PrincipalTag/dept': 'sales' } } };
  assert.equal(local({ identity: [condition] }).status, 'unknown');
  assert.equal(evaluateIam(snapshot([{ policies: { identity: [condition] } }]), {
    ...request, context: { 'aws:PrincipalTag/dept': null },
  }).status, 'deny');
  assert.equal(evaluateIam(snapshot([{ policies: { identity: [condition] } }]), {
    ...request, context: { 'aws:PrincipalTag/dept': 'sales' },
  }).status, 'allow');
});

test('T28 resolved and locally evaluated IAM sources for the same request conflict', () => {
  const data = snapshot([{ status: 'allow' }, { policies: { identity: [deny] } }]);
  const decision = evaluateIam(data, request);
  assert.equal(decision.status, 'unknown');
  assert.equal(decision.evidence[0].kind, 'inputConflict');
  assert.deepEqual(decision.evidence[0].records, ['iam-0', 'iam-1']);
});

test('resource Allow to an exact session differs from Allow to its IAM role ARN', () => {
  const roleArn = 'arn:aws:iam::A:role/analyst';
  const session = { ...user, type: 'iamSession', arn: 'arn:aws:sts::A:assumed-role/analyst/session', roleArn };
  function check(principal) {
    return evaluateIam(snapshot([{ policies: {
      identity: [], boundary: [], session: [],
      resource: [{ ...allow, Principal: { AWS: principal } }],
    } }], [session]), request).status;
  }
  assert.equal(check(session.arn), 'allow');
  assert.equal(check(roleArn), 'deny');
});

test('NotAction and NotResource matching and Glue UDF ARN', () => {
  assert.equal(local({ identity: [{ Effect: 'Allow', NotAction: 's3:Delete*', NotResource: 'arn:aws:s3:::other/*' }] }).status, 'allow');
  const resources = [
    { id: 'c', type: 'catalog', account: 'A', region: 'ap-northeast-1', name: 'root' },
    { id: 'd', type: 'database', parentId: 'c', account: 'A', region: 'ap-northeast-1', name: 'retail' },
    { id: 'f', type: 'udf', parentId: 'd', account: 'A', region: 'ap-northeast-1', name: 'calculate' },
  ];
  assert.equal(resourceArn(resources[2], resources), 'arn:aws:glue:ap-northeast-1:A:userDefinedFunction/retail/calculate');
  const child = { ...resources[0], id: 'child', name: 'external', parentId: 'c' };
  const database = { ...resources[1], parentId: undefined };
  const udf = { ...resources[2], catalogId: 'child' };
  assert.equal(resourceArn(udf, [resources[0], child, database, udf]),
    'arn:aws:glue:ap-northeast-1:A:userDefinedFunction/external/retail/calculate');
});

test('an incomplete local policy list cannot establish an implicit deny', () => {
  assert.equal(local({ identity: [], complete: false }).status, 'unknown');
  assert.equal(local({ identity: [deny], complete: false }).status, 'deny');
});

test('same-account explicit key policy can authorize decryption, while delegation to the account requires identity permission', () => {
  const kms = { ...request, action: 'kms:Decrypt', resource: 'arn:aws:kms:ap-northeast-1:A:key/key' };
  const check = policies => evaluateIam(snapshot([{ ...kms, policies }]), kms).status;
  assert.equal(check({ resource: [resourcePolicy] }), 'allow');
  const accountDelegation = { ...resourcePolicy, Principal: { AWS: 'arn:aws:iam::A:root' } };
  assert.equal(check({ resource: [accountDelegation] }), 'deny');
  assert.equal(check({ identity: [allow], resource: [accountDelegation] }), 'allow');
});

test('allow to an AWS account in a same-account bucket policy does not authorize an identity by itself', () => {
  const accountDelegation = { ...resourcePolicy, Principal: { AWS: 'arn:aws:iam::A:root' } };
  assert.equal(local({ resource: [accountDelegation] }).status, 'deny');
});

test('local S3 policy evaluation needs to know whose bucket policy applies', () => {
  const unscoped = { ...request, resourceAccount: undefined };
  const check = policies => evaluateIam(snapshot([{ ...unscoped, policies }]), unscoped).status;
  assert.equal(check({ identity: [allow] }), 'unknown');
  assert.equal(check({ identity: [deny] }), 'deny');
});

test('observed IAM applies to its observed request context only', () => {
  const data = snapshot([{ status: 'allow' }]);
  assert.equal(evaluateIam(data, request).status, 'allow');
  assert.equal(evaluateIam(data, { ...request, context: { 'aws:sourceVpce': 'different' } }).status, 'unknown');
});

test('the caller context cannot assert a different principal ARN', () => {
  const wrong = 'arn:aws:iam::A:role/Other';
  const conditional = { ...allow, Condition: { ArnEquals: { 'aws:PrincipalArn': wrong } } };
  const decision = evaluateIam(snapshot([{ policies: { identity: [conditional] } }]), {
    ...request, context: { 'AWS:PRINCIPALARN': wrong },
  });
  assert.equal(decision.status, 'unknown');
  assert.equal(decision.evidence[0].kind, 'inputConflict');
});

test('SCP that explicitly denies but has unknown applicability cannot veto definitively', () => {
  assert.equal(local({ identity: [allow], scp: { levels: [[deny]] } }).status, 'unknown');
});

test('u106#5 P2-2 an observed N/A cannot skip an actual IAM request', () => {
  const result = evaluateIam(snapshot([{ status: 'notApplicable' }]), request);
  assert.equal(result.status, 'unknown');
  assert.equal(result.evidence[0].kind, 'inputConflict');
});

test('u106#7 P3-1 reordering equivalent IAM context keys preserves the evidence ID', () => {
  const data = snapshot([{ policies: { identity: [allow] } }]);
  const id = context => evaluateIam(data, { ...request, context }).evidence[0].id;
  assert.equal(id({ a: 1, b: 2 }), id({ b: 2, a: 1 }));
  assert.notEqual(id({ a: 1, b: 2 }), id({ a: 1, b: 3 }));
});

test('u106#19 IAM evidence keeps reason and policy Sid as raw diagnostic parameters', () => {
  const reason = 'External reviewer: unchanged 意見';
  const [observed] = evaluateIam(snapshot([{ status: 'deny', reason }]), request).evidence;
  assert.equal(observed.code, 'iam.observedReason');
  assert.deepEqual(observed.params, { reason });
  assert.equal(Object.hasOwn(observed, 'message'), false);
  const [explicit] = local({ identity: [{ ...deny, Sid: 'DenyByExample' }] }).evidence;
  assert.equal(explicit.code, 'iam.explicitDenySid');
  assert.deepEqual(explicit.params, { sid: 'DenyByExample' });
  const [missing] = evaluateIam(snapshot([]), request).evidence;
  assert.equal(missing.code, 'iam.missing');
  assert.deepEqual(missing.params, { action: request.action, resource: request.resource });
});
