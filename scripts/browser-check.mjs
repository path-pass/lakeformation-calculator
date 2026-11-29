// Drives the built page (dist/) in headless Chrome at 360 px through the React entry and its real calculation
// worker, over the Chrome DevTools Protocol with Node's own WebSocket (no extra dependencies).
// It checks the interactions fixed after the review of the redesigned UI and records every CSP violation,
// uncaught error and console error; the run fails unless there are none.
// Chrome runs with a fresh profile in a temporary directory and can reach only the loopback server.
// Run `npm run build` first. Set CHROME_PATH when Chrome is not in a usual place, LF_SIM_SHOTS to a directory
// to save a 360 px screenshot after each passing check, and LF_SIM_TRACE=1 to log every protocol call.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoSnapshot } from '../site/demo.mjs';
import { msg } from '../site/diagnostics.mjs';
import { formatMessage } from '../site/i18n.mjs';
import { serveDist } from './serve-dist.mjs';

const text = (code, params) => formatMessage('en', msg(code, params));
const trace = process.env.LF_SIM_TRACE ? (...args) => console.error('[browser-check]', ...args) : () => {};
const chromes = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);

async function findChrome() {
  for (const path of chromes) {
    try { await access(path); return path; } catch { /* Try the next location. */ }
  }
  throw new Error('Chrome not found; set CHROME_PATH');
}

// Runs in the page before its own scripts: records CSP violations and downloads, and lets the check delay
// worker replies and wait until none is pending.
const pageHooks = `(() => {
  const check = window.__check = { csp: [], downloads: [], pending: 0, delay: 0 };
  document.addEventListener('securitypolicyviolation', event => check.csp.push(event.effectiveDirective + ' ' + event.blockedURI));
  if (!localStorage.getItem('lf-sim-language')) localStorage.setItem('lf-sim-language', 'en');
  const Native = window.Worker;
  window.Worker = class extends Native {
    postMessage(...args) { check.pending++; return super.postMessage(...args); }
    set onmessage(handler) {
      super.onmessage = handler && (event => {
        const run = () => { check.pending--; handler.call(this, event); };
        if (check.delay) setTimeout(run, check.delay); else run();
      });
    }
    get onmessage() { return super.onmessage; }
  };
  const blobs = new Map();
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = blob => { const url = createObjectURL.call(URL, blob); blobs.set(url, blob); return url; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && blobs.has(this.href)) { check.downloads.push({ name: this.download, blob: blobs.get(this.href) }); return; }
    return click.call(this);
  };
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const nameOf = element => (element.getAttribute('aria-label') || element.textContent || '').replace(/\\s+/g, ' ').trim();
  window.__find = (selector, name) => [...document.querySelectorAll(selector)].find(element => visible(element) && (name === undefined || nameOf(element) === name));
  window.__option = name => [...document.querySelectorAll('[role=option]')].find(element => visible(element) && nameOf(element).startsWith(name));
  window.__input = label => {
    const element = [...document.querySelectorAll('label')].find(item => visible(item) && nameOf(item).replace(/ \\*$/, '') === label);
    return element && document.getElementById(element.htmlFor);
  };
  window.__set = (element, value) => {
    // The native setter, so React sees the change as user input.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
})();`;

class Page {
  constructor(socket, sessionId) {
    this.socket = socket;
    this.sessionId = sessionId;
  }
  send(method, params = {}) { trace(method, method === 'Runtime.evaluate' ? params.expression.slice(0, 120) : ''); return this.socket.send(method, params, this.sessionId); }
  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(`${exceptionDetails.exception?.description ?? exceptionDetails.text}\n in: ${expression}`);
    return result.value;
  }
  async waitFor(expression, label = expression, timeout = 8000) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await this.eval(expression);
      if (value) return value;
      if (Date.now() > end) throw new Error('Timed out waiting for ' + label);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  /** Clicks the centre of the element an expression returns, with real mouse events, once it stops moving. */
  async click(element, label = element) {
    const where = `(() => { const element = ${element}; if (!element) return null;
      element.scrollIntoView({ block: 'center' }); const box = element.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      // Only when nothing (a closing menu, an overlay) covers the element.
      return element.contains(document.elementFromPoint(x, y)) ? JSON.stringify({ x, y }) : null; })()`;
    let box = await this.waitFor(where, label);
    for (let settled = false; !settled;) {
      await new Promise(resolve => setTimeout(resolve, 120));
      const again = await this.waitFor(where, label);
      settled = again === box;
      box = again;
    }
    box = JSON.parse(box);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
  }
  button(name) { return this.click(`__find('button, [role=tab], [role=menuitem], label', ${JSON.stringify(name)})`, `button "${name}"`); }
  async choose(label, option) {
    await this.click(`(__find('input[aria-label=${JSON.stringify(label)}]') ?? __input(${JSON.stringify(label)}))`, `select "${label}"`);
    await this.click(`__option(${JSON.stringify(option)})`, `option "${option}"`);
  }
  async key(key) {
    const codes = { Enter: [13, '\r'], Escape: [27], Tab: [9] };
    const [code, keyText] = codes[key];
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, ...(keyText ? { text: keyText } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
  }
  /** Waits until no worker request is pending. */
  idle() { return this.waitFor('window.__check.pending === 0', 'the worker to answer'); }
  async exportedScenario() {
    await this.eval('window.__check.downloads.length = 0');
    await this.button(text('app.menu.label'));
    await this.button(text('app.menu.exportScenario'));
    return JSON.parse(await this.waitFor(`window.__check.downloads[0]?.blob.text()`, 'the exported scenario'));
  }
}

function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  const listeners = [];
  let next = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    trace('<', message.id ?? message.method, message.error ? JSON.stringify(message.error) : '');
    if (message.id === undefined) return listeners.forEach(listener => listener(message));
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  };
  return new Promise((resolve, reject) => {
    socket.onerror = reject;
    socket.onopen = () => resolve({
      on: listener => listeners.push(listener),
      send: (method, params, sessionId) => new Promise((done, fail) => {
        const id = ++next;
        pending.set(id, { resolve: done, reject: fail });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
      close: () => socket.close(),
    });
  });
}

const sampleScenario = structuredClone(demoSnapshot);
sampleScenario.resources.push({ account: '111122223333', region: 'ap-northeast-1', id: 'events', name: 'events', type: 'table',
  parentId: 'retail', catalogId: 'catalog', columns: [{ name: 'label', type: 'string' }, { name: 'n', type: 'int' }, { name: 'note', type: 'string' }] });
sampleScenario.samples.events = [{ label: '', n: 123, note: 'NULL' }, { label: 'x', note: null }];

// Auditor may SELECT orders only for requests from the sales department (an attribute in the request context).
const contextScenario = structuredClone(demoSnapshot);
contextScenario.grants.push({ id: 'g-auditor-sales', principalId: 'auditor', selector: { type: 'named', resourceId: 'orders' },
  permissions: ['SELECT'], condition: { tags: { department: ['sales'] } } });
const synthetic = { account: '111122223333', region: 'ap-northeast-1' };
const partialScenario = structuredClone(demoSnapshot);
partialScenario.completeness.grants = 'partial';

const server = await serveDist();
const chromePath = await findChrome();
const profile = await mkdtemp(join(tmpdir(), 'lf-sim-chrome-'));
const chrome = spawn(chromePath, [
  '--headless=new', '--use-mock-keychain', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--lang=en-US',
  '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const chromeClosed = new Promise(resolve => chrome.once('close', resolve));
const problems = [];
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    let output = '';
    chrome.stderr.on('data', chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
    chrome.once('exit', code => reject(new Error(`Chrome exited (${code}): ${output}`)));
    chrome.once('error', reject);
  });
  socket = await connect(endpoint);
  const { targetId } = await socket.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await socket.send('Target.attachToTarget', { targetId, flatten: true });
  const page = new Page(socket, sessionId);
  socket.on(message => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Runtime.exceptionThrown') problems.push('exception: ' + message.params.exceptionDetails.exception?.description);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push('console error: ' + message.params.args.map(arg => arg.value ?? arg.description).join(' '));
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') problems.push('log error: ' + message.params.entry.text);
  });
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: pageHooks });
  const fresh = async () => {
    await page.send('Page.navigate', { url: server.site.href });
    await page.waitFor(`!!__find('button', ${JSON.stringify(text('app.ask.go'))})`, 'the ask page');
  };
  const step = name => page.click(`__find('.msteps button', ${JSON.stringify(name)})`, `step "${name}"`);
  const section = async (name, count) => {
    await step('1 ' + text('app.step.scenario'));
    await page.choose(text('app.scenario.sections'), `${text('app.section.' + name)} (${count})`);
  };
  const loadScenario = async scenario => {
    await page.button(text('app.menu.label'));
    await page.button(text('app.menu.editJson'));
    const jsonBox = `__find('textarea[aria-label=${JSON.stringify(text('app.json.label'))}]')`;
    await page.waitFor(`!!${jsonBox}`, 'the JSON dialog');
    await page.eval(`__set(${jsonBox}, ${JSON.stringify(JSON.stringify(scenario))})`);
    await page.button(text('app.json.apply'));
    await page.idle();
    await page.waitFor(`!${jsonBox}`, 'the JSON dialog to close');
  };
  const requestBox = `__input(${JSON.stringify(text('app.ask.moreJson'))})`;
  const setRequest = async request => {
    if (!await page.eval(`!!${requestBox}`)) await page.button('▸ ' + text('app.ask.more'));
    await page.eval(`__set(${requestBox}, ${JSON.stringify(typeof request === 'string' ? request : JSON.stringify(request))})`);
  };
  const opTitle = async () => {
    await page.button(text('app.ask.go'));
    return page.waitFor("document.getElementById('op-title')?.textContent", 'the operation answer');
  };
  const dataTitle = async () => {
    await page.button(text('app.ask.go'));
    return page.waitFor("document.getElementById('verdict-title')?.textContent", 'the data answer');
  };
  const rlsScenario = (policy, samples) => {
    const scenario = structuredClone(demoSnapshot);
    scenario.grants = scenario.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
    scenario.grants.push({ id: 'g-all', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
    scenario.rlsPolicies.push({ ...synthetic, id: 'rls', name: 'Synthetic', catalogId: 'catalog', attachmentColumns: [], ...policy });
    scenario.rlsAttachments.push({ ...synthetic, id: 'bind', policyId: 'rls', selector: { type: 'named', resourceId: 'orders' }, scope: { type: 'default' } });
    if (samples) scenario.samples.orders = samples; else delete scenario.samples.orders;
    return scenario;
  };
  const checks = {
    // #5 P3-1: the Answer step opens only an answer that exists for the current scenario and question.
    async answerStep() {
      const answerStep = `__find('.msteps button', ${JSON.stringify('3 ' + text('app.step.answer'))})`;
      assert.equal(await page.eval(`${answerStep}.disabled`), true, 'Answer step is disabled before any answer');
      await page.button(text('app.ask.go'));
      await page.waitFor(`!!document.getElementById('verdict-title')`, 'the answer');
      assert.equal(await page.eval(`${answerStep}.disabled`), false, 'Answer step is enabled once the answer is ready');
    },
    // #5 P2-5: changing the identity drops the observation recorded for the previous request.
    async observations() {
      await page.button(text('app.kind.op'));
      await page.button('▸ ' + text('app.ask.more'));
      const requestJson = `__find('textarea').value`;
      assert.match(await page.eval(requestJson), /"evidence"/);
      await page.choose(text('app.slot.principal'), 'Auditor');
      await page.waitFor(`!${requestJson}.includes('"evidence"')`, 'the observation to be dropped');
      assert.match(await page.eval(requestJson), /"workgroupMode": "iam"/, 'other request parameters stay');
    },
    // #6 P3-4: Esc closes only the term help inside a drawer; focus returns to its button and the draft stays.
    async termHelpEsc() {
      await section('resources', demoSnapshot.resources.length);
      await page.button(text('app.add.resource'));
      const nameInput = `__input(${JSON.stringify(text('app.col.name'))})`;
      await page.click(nameInput);
      await page.send('Input.insertText', { text: 'synthetic_table' });
      await page.waitFor(`${nameInput}?.value === 'synthetic_table'`, 'the typed name');
      const help = `__find('button', ${JSON.stringify(text('app.term.what', { term: text('app.term.lfTag.name') }))})`;
      await page.eval(`${help}.focus()`);
      await page.key('Enter');
      await page.waitFor(`!!__find('.term-pop')`, 'the term help');
      await page.key('Tab');
      assert.equal(await page.eval(`document.activeElement.textContent`), text('app.awsDocs'));
      await page.key('Escape');
      await page.waitFor(`!__find('.term-pop')`, 'the term help to close');
      // Past the drawer's closing transition, so a drawer that is on its way out is not mistaken for an open one.
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.equal(await page.eval(`${nameInput}?.value`), 'synthetic_table', 'the drawer and its draft stay');
      assert.equal(await page.eval(`document.activeElement === ${help}`), true, 'focus returns to the help button');
      await page.key('Escape');
      await page.waitFor(`!${nameInput}`, 'the drawer to close');
    },
    // #5 P2-1 / #7 P2-1: a second delete waits for the first; both apply, and a reply for an outdated scenario is dropped.
    async scenarioWrites() {
      await section('grants', demoSnapshot.grants.length + demoSnapshot.filters.length);
      const deleteButton = row => `document.querySelectorAll('.res-table tbody tr')[${row}]?.querySelector('button')`;
      await page.eval('window.__check.delay = 400');
      await page.click(deleteButton(0));
      await page.click(deleteButton(1));
      await page.idle();
      await page.waitFor(`!${deleteButton(0)}.disabled`, 'deletes to be available again');
      await page.click(deleteButton(0));
      await page.idle();
      assert.deepEqual((await page.exportedScenario()).grants.map(grant => grant.id), demoSnapshot.grants.slice(2).map(grant => grant.id),
        'the first two grants are deleted and stay deleted');
      await page.eval('window.__check.delay = 3000');
      await page.click(deleteButton(0));
      await page.button(text('app.menu.label'));
      await page.button(text('app.menu.loadExample'));
      await page.button(text('app.replace.confirm'));
      await page.idle();
      assert.deepEqual((await page.exportedScenario()).grants.map(grant => grant.id), demoSnapshot.grants.map(grant => grant.id),
        'a reply for the replaced scenario is not applied');
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.write.stale'))})`), 'the dropped change is reported');
    },
    // #5 P2-3 / #7 P2-2: an existing data filter and the form's own column limit cannot be combined; the draft stays.
    async filterWithColumns() {
      await section('grants', demoSnapshot.grants.length + demoSnapshot.filters.length);
      await page.button(text('app.add.grant'));
      await page.choose(text('app.grant.resource'), 'retail.orders');
      await page.button(text('app.grant.columnsInclude'));
      await page.button(text('app.grant.rowsExisting'));
      await page.choose(text('app.grant.filterPick'), 'us-totals');
      const conflict = JSON.stringify(text('app.grant.issue.existingFilterColumns'));
      await page.waitFor(`document.body.textContent.includes(${conflict})`, 'the conflict to be reported');
      const add = `__find('.drawer-footer button', ${JSON.stringify(text('app.grant.add'))})`;
      assert.equal(await page.eval(`${add}.disabled`), true, 'the grant cannot be added');
      await page.button(text('app.grant.fix.allColumns'));
      await page.waitFor(`!document.body.textContent.includes(${conflict})`, 'the conflict to be fixed');
      assert.equal(await page.eval(`${add}.disabled`), false, 'the fixed draft can be added');
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.grant.filterScope', { columns: text('app.grant.scopeInclude', { columns: 'total' }), rows: "region = 'US'" }))})`),
        'the columns and rows of the chosen filter are shown');
    },
    // #5 P2-4 / #7 P2-3: the source table view uses the identity from the result and keeps the request context.
    async sourceContext() {
      await loadScenario(contextScenario);
      await page.button(text('app.kind.op'));
      await page.button('▸ ' + text('app.ask.more'));
      const request = JSON.parse(await page.eval(`__find('textarea').value`));
      Object.assign(request.operation, { workgroupMode: 'iamPropagation', propagationPrincipalId: 'auditor' });
      request.context = { attributes: { 'context.iam.department': 'sales' } };
      await page.eval(`__set(__find('textarea'), ${JSON.stringify(JSON.stringify(request))})`);
      await page.button(text('app.ask.go'));
      await page.button(text('app.answer.tab.source', { table: 'retail.orders' }));
      await page.waitFor(`document.getElementById('verdict-title')?.textContent === ${JSON.stringify(text('app.data.title.all'))}`,
        'Auditor to see all of orders under the request context');
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.op.sourceAsNote', { principal: 'Auditor' }))})`));
    },
    // #5 P2-10: every list item the calculation could not decide is listed with its evidence.
    async unresolvedItems() {
      await loadScenario(partialScenario);
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.operation'), text('ui.ops.GetDatabases'));
      await page.button(text('app.ask.go'));
      await page.waitFor(`document.body.textContent.includes(${JSON.stringify(text('app.op.listUnresolvedTitle', { count: 2 }))})`, 'the undecided items');
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('.unresolved .mono')].map(item => item.textContent)`), ['retail', 'default']);
      // u113#5 P3-2: an undetermined request never reads as allowed.
      assert.equal(await page.eval(`document.querySelector('.outbox').textContent.includes(${JSON.stringify(text('app.op.listEmpty'))})`), false);
      assert.ok(await page.eval(`document.querySelector('.outbox').textContent.includes(${JSON.stringify(text('app.op.listEmptyUnknown'))})`));
      await page.button('retail');
      await page.waitFor(`!!document.querySelector('.unresolved .evidence li')`, 'the evidence of an undecided item');
    },
    // u113#5 P2-1 / #6 P2-1 / #7 P2-1: a file import still being parsed never replaces a scenario chosen later.
    async importAfterReplacement() {
      const importFile = name => page.eval(`(() => {
        const input = document.querySelector('input[type=file]');
        const data = new DataTransfer();
        data.items.add(new File([${JSON.stringify(JSON.stringify(sampleScenario))}], ${JSON.stringify(name)}, { type: 'application/json' }));
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await importFile('synthetic-import.json');
      await page.idle();
      assert.ok((await page.exportedScenario()).resources.some(item => item.id === 'events'), 'a normal import loads the file');
      await fresh();
      await page.eval('window.__check.delay = 3500');
      await importFile('late-import.json');
      await page.waitFor('window.__check.pending === 1', 'the import request');
      await page.button(text('app.menu.label'));
      await page.button(text('app.menu.newBlank'));
      await page.waitFor(`document.body.textContent.includes(${JSON.stringify(text('app.ask.emptyTitle'))})`, 'the blank scenario');
      assert.equal(await page.eval('window.__check.pending'), 1, 'the import is still pending');
      await page.idle();
      const exported = await page.exportedScenario();
      assert.deepEqual([exported.resources.length, exported.grants.length], [0, 0], 'the late import does not replace the blank scenario');
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.write.stale'))})`), 'the dropped import is reported');
    },
    // u113#6 P3-1: the term help closes when focus moves on, so Esc in the next field is the drawer's again.
    async termHelpTabPastLink() {
      await section('resources', demoSnapshot.resources.length);
      await page.button(text('app.add.resource'));
      const nameInput = `__input(${JSON.stringify(text('app.col.name'))})`;
      await page.click(nameInput);
      await page.send('Input.insertText', { text: 'synthetic_table' });
      await page.waitFor(`${nameInput}?.value === 'synthetic_table'`, 'the typed name');
      const help = `__find('button', ${JSON.stringify(text('app.term.what', { term: text('app.term.lfTag.name') }))})`;
      await page.eval(`${help}.focus()`);
      await page.key('Enter');
      await page.waitFor(`!!__find('.term-pop')`, 'the term help');
      await page.key('Tab');
      assert.equal(await page.eval(`document.activeElement.textContent`), text('app.awsDocs'));
      await page.key('Tab');
      await page.waitFor(`!__find('.term-pop')`, 'the term help to close when focus leaves it');
      assert.equal(await page.eval(`${nameInput}?.value`), 'synthetic_table', 'the drawer and its draft stay');
    },
    // u113#5 P2-2: the shortcuts are slot edits too; changing the identity drops the old observation.
    async shortcutDropsObservation() {
      await page.button(text('app.kind.op'));
      const edit = '▸ ' + text('app.ask.more');
      await page.button(edit);
      const request = JSON.parse(await page.eval("__find('textarea').value"));
      request.operation.evidence.resultConfiguration.id = 'old-analyst-observation';
      await page.eval(`__set(__find('textarea'), ${JSON.stringify(JSON.stringify(request))})`);
      await page.button(text('app.ask.example.auditor'));
      assert.equal(await page.eval(`__find('input[aria-label="${text('app.slot.principal')}"]').value`), 'Auditor');
      await page.button(text('app.kind.op'));
      if (!await page.eval(`!!__find('textarea')`)) await page.button(edit);
      assert.doesNotMatch(await page.eval(`__find('textarea').value`), /old-analyst-observation/);
    },
    // u113#5 P2-2 / #6 P2-2: applying a whole scenario as JSON drops observations of the old one.
    async wholeJsonDropsObservation() {
      await page.button(text('app.kind.op'));
      await page.button('▸ ' + text('app.ask.more'));
      assert.match(await page.eval("__find('textarea').value"), /demo-managed-results/);
      const scenario = structuredClone(demoSnapshot);
      Object.assign(scenario.principals.find(item => item.id === 'analyst'), { name: 'Replacement analyst', arn: 'arn:aws:iam::111122223333:role/ReplacementAnalyst' });
      await loadScenario(scenario);
      const request = await page.eval(`__input(${JSON.stringify(text('app.ask.moreJson'))}).value`);
      assert.doesNotMatch(request, /demo-managed-results/);
      assert.match(request, /"workgroupMode": "iam"/, 'other request parameters stay');
    },
    // u113#5 P2-3 / #7 P2-2: a grant through the caller's group keeps the source table view.
    async groupGrantSourceView() {
      const scenario = structuredClone(demoSnapshot);
      scenario.principals.push({ account: '111122223333', id: 'reporting-team', name: 'Synthetic Reporting Team', type: 'group' });
      scenario.principals.find(item => item.id === 'analyst').groups = ['reporting-team'];
      scenario.grants = scenario.grants.filter(grant => !['g-orders-id', 'g-orders-totals'].includes(grant.id));
      scenario.grants.push({ id: 'g-team', principalId: 'reporting-team', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'] });
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await page.button(text('app.ask.go'));
      await page.waitFor("!!document.getElementById('op-title')", 'the Athena answer');
      // u113#12 P2-2: the timeline names the same reader as the source table view, not the grantee group.
      assert.equal(await page.eval(`[...document.querySelectorAll('.timeline > .tl')].find(item => item.querySelector('.tl-toggle').textContent.startsWith(${JSON.stringify(text('ui.step.source'))}))?.querySelector('.who').textContent`), 'RetailAnalyst');
      await page.button(text('app.answer.tab.source', { table: 'retail.orders' }));
      await page.waitFor(`!!document.getElementById('verdict-title')`, 'the source table view');
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.op.sourceAsNote', { principal: 'RetailAnalyst' }))})`));
    },
    // u113#5 P2-4: a query on a table link offers the linked table's columns.
    async tableLinkColumns() {
      const scenario = structuredClone(demoSnapshot);
      scenario.resources.push({ account: '111122223333', region: 'ap-northeast-1', id: 'orders-link', name: 'orders_link', type: 'tableLink', parentId: 'default', targetId: 'orders' });
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.target'), 'orders_link');
      await page.click(`__find('input[aria-label="${text('app.slot.columns')}"]')`);
      await page.waitFor("!!__option('customer_email')", 'the linked table columns');
    },
    // u113#5 P3-1: a proposed grant saved with its new row condition reopens without a conflict and can be used.
    async savedProposalReopens() {
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.operation'), text('ui.ops.GrantPermissions'));
      await page.button(text('app.slot.choose.proposedGrant'));
      await page.choose(text('app.grant.recipient'), 'Auditor');
      await page.choose(text('app.grant.resource'), 'retail.orders');
      await page.button(text('app.grant.columnsInclude'));
      await page.choose(text('app.grant.columnsPick'), 'id');
      await page.key('Tab'); // Leaves the column picker, whose list stays open while it has focus.
      await page.button(text('app.grant.rowsFilter'));
      await page.waitFor(`!!__find('textarea[aria-label="${text('app.grant.predicate')}"]')`, 'the condition field');
      await page.eval(`__set(__find('textarea[aria-label="${text('app.grant.predicate')}"]'), "region = 'US'")`);
      await page.button(text('app.grant.saveToScenario'));
      await page.idle();
      const trigger = "__find('.slot-button')";
      await page.waitFor(`${trigger}?.textContent.includes('SELECT') && !__find('.drawer-footer')`, 'the saved proposal');
      await page.click(trigger);
      await page.waitFor(`document.body.textContent.includes(${JSON.stringify(text('app.grant.filterScope', { columns: text('app.grant.scopeInclude', { columns: 'id' }), rows: "region = 'US'" }))})`, 'the saved filter');
      assert.equal(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.grant.issue.existingFilterColumns'))})`), false, 'no column conflict');
      assert.equal(await page.eval(`__find('.drawer-footer button', ${JSON.stringify(text('app.grant.usePropose'))}).disabled`), false, 'the proposal can be used');
    },
    // u113#7 P3-1: a revoked grant with an undetermined condition leaves a known row range known.
    async revokedGrantRange() {
      const scenario = structuredClone(demoSnapshot);
      scenario.grants.push({ id: 'g-revoked', principalId: 'analyst', selector: { type: 'named', resourceId: 'orders' }, permissions: ['SELECT'],
        columns: { include: ['total'] }, condition: { status: 'unknown' }, revoked: true });
      await loadScenario(scenario);
      await page.button(text('app.ask.go'));
      await page.waitFor(`!!document.getElementById('verdict-title')`, 'the answer');
      assert.equal(await page.eval("document.getElementById('verdict-title').textContent"), text('app.data.title.partial'));
    },
    // u113#10 P2-1: the S3 path slot decides the object; a JSON objectArn for another object is ignored.
    async s3PathSlotOwnsObject() {
      const scenario = structuredClone(demoSnapshot);
      for (const [object, status] of [['selected', 'deny'], ['other', 'allow']]) {
        scenario.iam.push({ id: object + '-read', principalId: 'analyst', action: 's3:GetObject', scope: 'callerStorage', resource: 'arn:aws:s3:::synthetic-review/' + object, status });
      }
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.operation'), text('ui.ops.S3GetObject'));
      const path = 's3://synthetic-review/selected';
      await page.eval(`__set(__find('input[aria-label=${JSON.stringify(text('app.slot.path'))}]'), ${JSON.stringify(path)})`);
      await setRequest({ operation: { encrypted: false, bucketAccount: synthetic.account, objectArn: 'arn:aws:s3:::synthetic-review/other' } });
      assert.equal(await opTitle(), text('app.op.title.files.deny', { path }));
    },
    // u113#10 P2-2: replacing the scenario drops request observations such as context.predicateResults.
    async replacementDropsContextObservations() {
      const predicate = 'EXISTS (SELECT 1 FROM retail.products)';
      const scenario = rlsScenario({ predicate, referenceTableIds: ['products'], status: 'VALID' }, [{ id: '1', region: 'US', total: '2.00' }]);
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await page.button('▸ ' + text('app.ask.more'));
      const current = JSON.parse(await page.eval(`${requestBox}.value`));
      current.context = { attributes: { 'context.iam.department': 'sales' },
        predicateResults: [{ id: 'old-sample-result', principalId: 'analyst', resourceId: 'orders', mode: 'RLS', predicate, sampleIndex: 0, status: 'allow' }] };
      await setRequest(current);
      scenario.samples.orders = [{ id: '2', region: 'JP', total: '9.00' }];
      await loadScenario(scenario);
      const request = JSON.parse(await page.eval(`${requestBox}.value`));
      assert.equal(request.context.predicateResults, undefined, 'the observation of the old sample is gone');
      assert.deepEqual(request.context.attributes, { 'context.iam.department': 'sales' }, 'ordinary request parameters stay');
    },
    // u113#11 P2-1: an unfinished request draft cannot bring an old observation back once it is repaired.
    async unfinishedDraftAcrossReplacement() {
      await page.button(text('app.kind.op'));
      await page.button('▸ ' + text('app.ask.more'));
      const request = JSON.parse(await page.eval(`${requestBox}.value`));
      request.operation.evidence.resultConfiguration.id = 'old-synthetic-observation';
      const valid = JSON.stringify(request);
      await setRequest(valid.slice(0, -1));
      const scenario = structuredClone(demoSnapshot);
      Object.assign(scenario.principals.find(item => item.id === 'analyst'), { name: 'Replacement analyst', arn: 'arn:aws:iam::111122223333:role/ReplacementAnalyst' });
      await loadScenario(scenario);
      assert.equal(await page.eval(`${requestBox}.value`), valid.slice(0, -1), 'the unfinished draft is kept for the user');
      await setRequest(valid);
      await page.waitFor(`!${requestBox}.value.includes('old-synthetic-observation')`, 'the repaired draft to lose the old observation');
      assert.equal(await opTitle(), text('app.op.title.query.unknown'));
    },
    // u113#11 P2-2: Cancel while the whole scenario JSON is being parsed leaves the scenario unchanged.
    async cancelWholeJson() {
      const jsonBox = `__find('textarea[aria-label=${JSON.stringify(text('app.json.label'))}]')`;
      const edited = structuredClone(demoSnapshot);
      edited.grants = edited.grants.slice(1);
      const submit = async () => {
        await page.button(text('app.menu.label'));
        await page.button(text('app.menu.editJson'));
        await page.waitFor(`!!${jsonBox}`, 'the JSON dialog');
        await page.eval(`__set(${jsonBox}, ${JSON.stringify(JSON.stringify(edited))})`);
        await page.button(text('app.json.apply'));
        await page.waitFor('window.__check.pending === 1', 'the pending parse');
      };
      await page.eval('window.__check.delay = 2000');
      await submit();
      await page.button(text('app.cancel'));
      await page.waitFor(`!${jsonBox}`, 'the dialog to close');
      assert.equal(await page.eval('window.__check.pending'), 1, 'cancelled before the reply');
      await page.idle();
      assert.deepEqual((await page.exportedScenario()).grants.map(grant => grant.id), demoSnapshot.grants.map(grant => grant.id), 'the cancelled JSON is not applied');
      await submit();
      await page.idle();
      await page.waitFor(`!${jsonBox}`, 'the applied dialog to close');
      assert.deepEqual((await page.exportedScenario()).grants.map(grant => grant.id), edited.grants.map(grant => grant.id), 'without Cancel it applies');
    },
    // u113#11 P2-3: a file named like the built-in example is still a file: no example shortcuts, no example observations.
    async fileNamedExample() {
      await page.eval(`(() => {
        const input = document.querySelector('input[type=file]');
        const data = new DataTransfer();
        data.items.add(new File([${JSON.stringify(JSON.stringify(demoSnapshot))}], 'example', { type: 'application/json' }));
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.idle();
      await page.waitFor(`document.querySelector('.scenario-bar b')?.textContent === 'example'`, 'the file name');
      assert.equal(await page.eval(`!!__find('button', ${JSON.stringify(text('app.ask.example.athena'))})`), false, 'no built-in shortcuts');
    },
    // u113#10 P2-3: a source checked through IAM shows the IAM read check, not a Lake Formation data view.
    async hybridSourceIam() {
      const scenario = structuredClone(demoSnapshot);
      Object.assign(scenario.resources.find(item => item.id === 'orders'), { registration: 'hybrid', iamAllowedPrincipals: true, storageEncrypted: false, bucketAccount: synthetic.account });
      scenario.locations[0].mode = 'hybrid';
      scenario.grants = scenario.grants.filter(item => !['g-orders-id', 'g-orders-totals'].includes(item.id));
      scenario.iam.push({ id: 'read-orders-iam', principalId: 'analyst', action: 's3:GetObject', scope: 'sourceStorage', resource: 'arn:aws:s3:::synthetic-retail/orders/file', status: 'allow' });
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await setRequest({ operation: { workgroupMode: 'iam', workgroupArn: 'arn:aws:athena:ap-northeast-1:111122223333:workgroup/synthetic',
        sourcePath: 's3://synthetic-retail/orders/file', resultMode: 'managed', defaultDatabaseId: 'default',
        evidence: { resultConfiguration: { id: 'synthetic-managed-results', status: 'allow' } } } });
      assert.equal(await opTitle(), text('app.op.title.query.allow'));
      assert.equal(await page.eval(`!!__find('[role=tab]', ${JSON.stringify(text('app.answer.tab.source', { table: 'retail.orders' }))})`), false, 'no Lake Formation data view');
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.op.sourceIamHybrid', { table: 'retail.orders' }))})`));
    },
    // u113#10 P3-1 / #12 P2-1: undetermined rows are never shown as the whole table.
    async undeterminedRows() {
      await loadScenario(rlsScenario({ predicate: 'TRUE' }));
      assert.equal(await dataTitle(), text('app.data.title.partialUncertain'), 'a policy whose status is missing');
      await fresh();
      await loadScenario(rlsScenario({ predicate: 'TRUE', status: 'VALID' }));
      assert.equal(await dataTitle(), text('app.data.title.all'), 'the same policy with its status');
      await fresh();
      await loadScenario(rlsScenario({ predicate: 'EXISTS (SELECT 1 FROM retail.products)', referenceTableIds: ['products'], status: 'VALID' }));
      assert.equal(await dataTitle(), text('app.data.title.partialUncertain'), 'a subquery without samples');
    },
    // u113#12 P2-3: the GetTables database slot owns databaseId.
    async getTablesDatabaseSlot() {
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.operation'), text('ui.ops.GetTables'));
      await page.choose(text('app.slot.target'), 'retail');
      await setRequest({});
      const plain = await opTitle();
      await page.button(text('app.answer.change'));
      await setRequest({ operation: { databaseId: 'default' } });
      assert.equal(await opTitle(), plain);
    },
    // u113#12 P3-1: a link whose target is missing reads as a target problem.
    async danglingLinkSource() {
      const scenario = structuredClone(demoSnapshot);
      scenario.resources.push({ ...synthetic, id: 'dangling', name: 'dangling_orders', type: 'tableLink', parentId: 'default', targetId: 'missing-orders', targetStatus: 'missing' });
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.target'), 'dangling_orders');
      await opTitle();
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.op.sourceTargetUnresolved', { table: 'dangling_orders' }))})`), 'the target problem is named');
      assert.equal(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.op.sourceActorUnknown'))})`), false, 'no claim of an unknown identity');
    },
    // u113#14 P2-1: editing a sample row ends the observation made for the old row.
    async sampleEditDropsRowObservation() {
      const predicate = 'EXISTS (SELECT 1 FROM retail.products)';
      await loadScenario(rlsScenario({ predicate, referenceTableIds: ['products'], status: 'VALID' }, [{ id: '1', region: 'US', total: '2.00' }]));
      await page.button(text('app.kind.op'));
      await page.button('▸ ' + text('app.ask.more'));
      const current = JSON.parse(await page.eval(`${requestBox}.value`));
      current.context = { predicateResults: [{ id: 'old-sample-allow', principalId: 'analyst', resourceId: 'orders', mode: 'RLS', predicate, sampleIndex: 0, status: 'allow' }] };
      await setRequest(current);
      const cell = 'document.querySelector("table.vis tbody tr td:nth-child(2)")';
      const readCell = async () => {
        await opTitle();
        await page.button(text('app.op.sourceOpen'));
        await page.waitFor(`${cell}?.className`, 'the source sample');
        return page.eval(`[${cell}.textContent, ${cell}.className]`);
      };
      assert.deepEqual(await readCell(), ['1', 'c-allow'], 'the observation applies to the row it was made for');
      await section('samples', 1);
      await page.choose(text('app.col.table'), 'retail.orders');
      const idInput = `__find('input[aria-label=${JSON.stringify(text('app.samples.cell', { row: 1, column: 'id' }))}]')`;
      await page.waitFor(`${idInput}?.value`, 'the sample editor');
      await page.eval(`__set(${idInput}, '2')`);
      await page.button(text('app.samples.save'));
      await page.idle();
      await step('2 ' + text('app.step.ask'));
      if (!await page.eval(`!!${requestBox}`)) await page.button('▸ ' + text('app.ask.more'));
      assert.doesNotMatch(await page.eval(`${requestBox}.value`), /old-sample-allow/);
      const edited = await readCell();
      assert.equal(edited[1], 'c-unknown', 'the edited row is undetermined without an observation: ' + JSON.stringify(edited));
      assert.equal((await page.exportedScenario()).samples.orders[0].id, '2');
    },
    // u113#14 P2-2: the UDF slot owns the target; databaseId and name in the request JSON cannot reroute it.
    async udfSlotOwnsTarget() {
      const scenario = structuredClone(demoSnapshot);
      scenario.resources.push(
        { ...synthetic, id: 'selected-udf', name: 'selected_udf', type: 'udf', parentId: 'retail', governanceMode: 'LAKE_FORMATION' },
        { ...synthetic, id: 'different-udf', name: 'different_udf', type: 'udf', parentId: 'retail', governanceMode: 'NONE' },
        { ...synthetic, id: 'retail-link', name: 'retail_link', type: 'databaseLink', parentId: 'catalog', targetId: 'retail' },
      );
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await page.choose(text('app.slot.operation'), text('ui.ops.EmrExecuteUdf'));
      await page.choose(text('app.slot.target'), 'selected_udf');
      await setRequest({ operation: { engine: 'emrEc2', engineVersion: '8.2', mode: 'fta', executionPrincipalId: 'analyst', databaseId: 'retail-link', name: 'different_udf' } });
      await opTitle();
      await page.eval('window.__check.downloads.length = 0');
      await page.button(text('app.menu.label'));
      await page.button(text('app.menu.exportResult'));
      const result = JSON.parse(await page.waitFor('window.__check.downloads[0]?.blob.text()', 'the exported result'));
      assert.deepEqual([result.query.operation.databaseId, result.query.operation.name, result.operation.targetId], [undefined, undefined, 'selected-udf']);
    },
    // u113#14 P3-1: the operation's source summary carries the same uncertainty as the source grid.
    async operationSummaryUncertainty() {
      await loadScenario(rlsScenario({ predicate: 'TRUE' }));
      await page.button(text('app.kind.op'));
      await opTitle();
      const summary = await page.eval("document.querySelector('.see').textContent");
      assert.ok(summary.includes(text('app.op.sourceRowsUncertain', { table: 'retail.orders', column: 'id' })), summary);
      await page.button(text('app.op.sourceOpen'));
      assert.equal(await page.waitFor("document.getElementById('verdict-title')?.textContent", 'the source verdict'), text('app.data.title.partialUncertain'));
    },
    // u113#14 P3-2: a condition on a request time the request lacks is undetermined even without samples.
    async requestTimeWithoutSamples() {
      await loadScenario(rlsScenario({ predicate: "CURRENT_DATE = DATE '2026-01-01'", status: 'VALID' }));
      assert.equal(await dataTitle(), text('app.data.title.partialUncertain'));
    },
    // u113#14 P3-3: when the source tab disappears with a new result, the operation answer is shown instead of nothing.
    async sourceTabFallsBack() {
      await page.button(text('app.kind.op'));
      await opTitle();
      await page.button(text('app.op.sourceOpen'));
      await page.waitFor("!!document.querySelector('table.vis')", 'the source grid');
      const scenario = structuredClone(demoSnapshot);
      Object.assign(scenario.resources.find(item => item.id === 'orders'), { registration: 'hybrid', iamAllowedPrincipals: true });
      scenario.locations[0].mode = 'hybrid';
      scenario.grants = scenario.grants.filter(item => !['g-orders-id', 'g-orders-totals'].includes(item.id));
      await loadScenario(scenario);
      await page.waitFor("!!document.getElementById('op-title')", 'the operation answer after the source tab is gone');
      assert.equal(await page.eval(`__find('[role=tab][aria-selected=true]')?.textContent`), text('app.answer.tab.op'));
      assert.ok(await page.eval(`document.body.textContent.includes(${JSON.stringify(text('app.op.sourceIamHybrid', { table: 'retail.orders' }))})`), 'it says why');
    },
    // u113#14 P3-4: an unregistered table is checked with IAM and is not described as hybrid access.
    async unregisteredIam() {
      const scenario = structuredClone(demoSnapshot);
      Object.assign(scenario.resources.find(item => item.id === 'orders'), { registration: 'unregistered', iamAllowedPrincipals: true });
      scenario.locations[0].mode = 'unregistered';
      await loadScenario(scenario);
      await page.button(text('app.kind.op'));
      await opTitle();
      const summary = await page.eval("[...document.querySelectorAll('.see')].map(item => item.textContent).join(' ')");
      assert.ok(summary.includes(text('app.op.sourceIamUnregistered', { table: 'retail.orders' })), summary);
      assert.doesNotMatch(summary, /hybrid/i);
    },
    // At 360 px the page itself never scrolls sideways; wide tables scroll inside their own box.
    async narrowLayout() {
      for (const [name, count] of [['grants', demoSnapshot.grants.length + demoSnapshot.filters.length], ['resources', demoSnapshot.resources.length]]) {
        await section(name, count);
        const overflow = await page.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
        assert.ok(overflow <= 0, `no horizontal page overflow on ${name} at 360 px (${overflow} px)`);
      }
    },
    // #5 P2-2 / #7 P2-4: saving samples keeps values that were not edited, and re-encodes only the edited cell.
    async sampleFidelity() {
      await loadScenario(sampleScenario);
      await section('samples', 4);
      await page.choose(text('app.col.table'), 'retail.events');
      const cell = (row, column) => `__find('input[aria-label=${JSON.stringify(text('app.samples.cell', { row, column }))}]')`;
      await page.waitFor(`!!${cell(2, 'note')}`, 'the sample rows');
      await page.button(text('app.samples.save'));
      await page.idle();
      assert.deepEqual((await page.exportedScenario()).samples.events, sampleScenario.samples.events, 'saving unchanged keeps every value');
      await page.eval(`__set(${cell(2, 'label')}, 'y')`);
      await page.button(text('app.samples.save'));
      await page.idle();
      assert.deepEqual((await page.exportedScenario()).samples.events, [sampleScenario.samples.events[0], { label: 'y', note: null }],
        'only the edited cell changes');
    },
  };
  const failures = [];
  const csp = [];
  for (const [name, check] of Object.entries(checks)) {
    await fresh();
    try {
      await check();
      if (process.env.LF_SIM_SHOTS) {
        const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        await writeFile(join(process.env.LF_SIM_SHOTS, `${name}-360.png`), Buffer.from(data, 'base64'));
      }
      console.log('ok   ' + name);
    } catch (error) {
      failures.push(name);
      console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`);
    }
    csp.push(...await page.eval('window.__check.csp'));
  }
  console.log(`CSP violations: ${csp.length}${csp.length ? ' ' + JSON.stringify(csp) : ''}; errors: ${problems.length}${problems.length ? ' ' + JSON.stringify(problems) : ''}`);
  assert.deepEqual(failures, [], 'every check passes');
  assert.deepEqual(csp, [], 'no CSP violations');
  assert.deepEqual(problems, [], 'no uncaught errors or console errors');
  console.log('Browser check passed at 360 px through the React entry and the real worker.');
} finally {
  const forceClose = setTimeout(() => {
    chrome.kill('SIGKILL');
    chrome.stderr.destroy();
  }, 5000);
  if (socket) {
    // Chrome may disconnect before replying. Wait for the child process and its stderr to close.
    void socket.send('Browser.close').catch(() => chrome.kill());
  } else {
    chrome.kill();
  }
  await chromeClosed;
  clearTimeout(forceClose);
  socket?.close();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(error => {
    console.warn('Warning: could not remove temporary Chrome profile:', error.message);
  });
}
