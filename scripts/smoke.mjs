import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const base = '/lakeformation-calculator/';
const directory = new URL('../site/', import.meta.url);
const files = new Set(await readdir(directory));
const media = { html: 'text/html', mjs: 'text/javascript', css: 'text/css', json: 'application/json' };
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://127.0.0.1');
  const name = pathname.slice(base.length) || 'index.html';
  if (!pathname.startsWith(base) || !files.has(name)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(new URL(name, directory));
    response.writeHead(200, { 'Content-Type': media[name.split('.').at(-1)] + '; charset=utf-8' }).end(content);
  } catch {
    response.writeHead(500).end();
  }
});
server.listen(Number(process.env.LF_SIM_PORT ?? 0), '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const site = new URL(base, origin);

if (process.argv.includes('--serve')) {
  console.log(site.href);
} else {
  try {
    for (const file of files) {
      assert.match(file, /^[\w-]+\.(?:html|mjs|css|json)$/, `Unexpected Pages asset: ${file}`);
      if (file.endsWith('.mjs')) {
        execFileSync(process.execPath, ['--check', fileURLToPath(new URL(file, directory))]);
      }
    }
    const pages = await Promise.all([fetch(site), fetch(site)]);
    assert.deepEqual(pages.map(response => response.status), [200, 200]);
    const [html, refresh] = await Promise.all(pages.map(response => response.text()));
    assert.equal(html, refresh);
    assert.match(html, /<title data-i18n="ui\.title">Lake Formation Permissions Simulator<\/title>/);
    assert.equal((await fetch(new URL('/app.mjs', origin))).status, 404);
    const loaded = new Set();
    async function readAsset(reference, parent) {
      assert.match(reference, /^\.\/[\w-]+\.(mjs|css)$/, `Asset must be relative: ${reference}`);
      const url = new URL(reference, parent);
      assert.equal(url.origin, origin);
      assert.ok(url.pathname.startsWith(base));
      if (loaded.has(url.href)) return;
      loaded.add(url.href);
      const response = await fetch(url);
      assert.equal(response.status, 200, url.href);
      if (reference.endsWith('.css')) {
        assert.match(response.headers.get('Content-Type'), /^text\/css/);
        assert.doesNotMatch(await response.text(), /@import|url\(/i);
      } else {
        assert.match(response.headers.get('Content-Type'), /^text\/javascript/);
        const code = await response.text();
        for (const match of code.matchAll(/(?:^|\n)\s*(?:import|export) .*? from ['"]([^'"]+)['"]/g)) {
          await readAsset(match[1], url);
        }
        for (const match of code.matchAll(/new Worker\(new URL\(['"]([^'"]+)['"], import\.meta\.url\)/g)) {
          await readAsset(match[1], url);
        }
      }
    }
    for (const match of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
      await readAsset(match[1], site);
    }
    assert.equal(loaded.size, [...files].filter(file => /\.(mjs|css)$/.test(file)).length);
    console.log(`Pages subpath direct hit and refresh passed; checked ${loaded.size} relative CSS/JS assets.`);
  } finally {
    server.close();
  }
}
