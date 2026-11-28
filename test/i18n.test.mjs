import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { DiagnosticError, msg } from '../site/diagnostics.mjs';
import { languages, messages, chooseLanguage, formatMessage } from '../site/i18n.mjs';
import { demoSnapshot, demoQuery } from '../site/demo.mjs';
import { simulate } from '../site/simulator.mjs';

test('all three message tables have exactly the same nonempty keys and placeholders', () => {
  assert.deepEqual(languages.map(item => item.code), ['zh-CN', 'en', 'ja']);
  const keys = Object.keys(messages.en).sort();
  assert.ok(keys.length > 100);
  for (const { code } of languages) {
    assert.deepEqual(Object.keys(messages[code]).sort(), keys);
    for (const key of keys) {
      const template = messages[code][key];
      assert.equal(typeof template, 'string', code + ':' + key);
      assert.ok(template.trim(), code + ':' + key);
      const slots = str => [...new Set(str.match(/\{[A-Za-z][A-Za-z0-9]*\}/g) ?? [])].sort();
      assert.deepEqual(slots(template), slots(messages.en[key]), code + ':' + key);
    }
  }
});

test('language preference uses the stored choice or the first supported browser language', () => {
  assert.equal(chooseLanguage(['ja-JP', 'en-US'], 'zh-CN'), 'zh-CN');
  assert.equal(chooseLanguage(['fr-FR', 'ja-JP']), 'ja');
  assert.equal(chooseLanguage(['zh-Hant-TW', 'en-US']), 'zh-CN');
  assert.equal(chooseLanguage(['en-GB']), 'en');
  assert.equal(chooseLanguage(['fr-FR'], 'invalid'), 'en');
});

test('diagnostics are structured, and formatting preserves AWS tokens and input parameters', () => {
  const issue = msg('input.resourceUnresolved', { action: 'SELECT' });
  const error = new DiagnosticError(issue);
  assert.equal(error.message, issue.code);
  assert.deepEqual(error.issues, [issue]);
  for (const { code } of languages) assert.match(formatMessage(code, issue), /SELECT/);
  assert.equal(new Set(languages.map(({ code }) => formatMessage(code, issue))).size, 3);
  assert.doesNotMatch(formatMessage('ja', issue), /\{action\}/);
});

test('every literal diagnostic and HTML label has a message in the catalog', async () => {
  const site = new URL('../site/', import.meta.url);
  const files = (await readdir(site)).filter(name => name.endsWith('.mjs') || name.endsWith('.html'));
  for (const file of files) {
    const source = await readFile(new URL(file, site), 'utf8');
    for (const [, code] of source.matchAll(/msg\('([a-zA-Z0-9.]+)'[,)]/g)) {
      assert.ok(Object.hasOwn(messages.en, code), file + ': ' + code);
    }
    for (const [, code] of source.matchAll(/data-i18n(?:-placeholder|-aria-label)?="([^"]+)"/g)) {
      assert.ok(Object.hasOwn(messages.en, code), file + ': ' + code);
    }
  }
});

test('the simulation export contains format-ready evidence and no locale-dependent prose', () => {
  const result = simulate(demoSnapshot, demoQuery);
  const exported = JSON.stringify(result);
  assert.doesNotMatch(exported, /\p{Script=Han}/u);
  const evidence = result.operation.evidence;
  assert.ok(evidence.length > 10);
  for (const item of evidence) {
    assert.equal(Object.hasOwn(item, 'message'), false);
    assert.ok(Object.hasOwn(messages.en, item.code), item.code);
    for (const { code } of languages) assert.doesNotMatch(formatMessage(code, item), /\{[A-Za-z][A-Za-z0-9]*\}/);
  }
  assert.deepEqual(JSON.parse(exported), result);
});
