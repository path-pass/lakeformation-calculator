// Serves the built site (dist/) under a GitHub Pages project subpath and checks direct hits, refresh,
// the CSP meta tag, and that every CSS/JS/worker asset loads through a relative URL.
// This is an HTTP check of the files only: whether the page runs under the policy without violations is
// checked in a real browser by scripts/browser-check.mjs.
// Run `npm run build` first. With --serve it only prints a local URL for manual checks.
import assert from 'node:assert/strict';
import { base, serveDist } from './serve-dist.mjs';

// The policy the page must keep, written out here on purpose: it is not read from scripts/csp.mjs, so a change
// that loosens the build's policy fails this check until this expectation is changed too.
const expectedPolicy = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";

const { files, origin, site, close } = await serveDist();

if (process.argv.includes('--serve')) {
  console.log(site.href);
} else {
  try {
    for (const file of files) {
      if (!file.includes('.')) continue;
      assert.match(file, /^(?:assets\/)?[\w.-]+\.(?:html|js|css|svg)$/, `Unexpected Pages asset: ${file}`);
    }
    const pages = await Promise.all([fetch(site), fetch(new URL('index.html', site))]);
    assert.deepEqual(pages.map(response => response.status), [200, 200]);
    const [html, refresh] = await Promise.all(pages.map(response => response.text()));
    assert.equal(html, refresh);
    const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
    assert.equal(csp?.[1], expectedPolicy, 'The built page carries exactly the expected CSP');
    assert.equal(html.match(/http-equiv="Content-Security-Policy"/g)?.length, 1, 'The page has one CSP meta tag');
    assert.doesNotMatch(html, /<style|\sstyle="/, 'No inline styles in the page');
    assert.doesNotMatch(html.replace(/<script[^>]*src="[^"]+"[^>]*><\/script>/g, ''), /<script/, 'No inline scripts');
    assert.equal((await fetch(new URL('/index.html', origin))).status, 404);
    const loaded = new Set();
    async function readAsset(reference, parent) {
      assert.match(reference, /^\.\.?\/[\w./-]+\.(js|css|svg)$|^[\w.-]+\.js$/, `Asset must be relative: ${reference}`);
      const url = new URL(reference, parent);
      assert.equal(url.origin, origin);
      assert.ok(url.pathname.startsWith(base), url.href);
      if (loaded.has(url.href)) return;
      loaded.add(url.href);
      const response = await fetch(url);
      assert.equal(response.status, 200, url.href);
      const text = await response.text();
      if (reference.endsWith('.css')) {
        assert.match(response.headers.get('Content-Type'), /^text\/css/);
        assert.doesNotMatch(text, /@import|url\(/i);
      } else if (reference.endsWith('.js')) {
        assert.match(response.headers.get('Content-Type'), /^text\/javascript/);
        for (const match of text.matchAll(/(?:import|from)\s*["'](\.\.?\/[^"']+)["']/g)) await readAsset(match[1], url);
        for (const match of text.matchAll(/new URL\(\s*[`"']([^`"']+\.js)[`"']\s*,\s*import\.meta\.url\)/g)) await readAsset(match[1], url);
      }
    }
    for (const match of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) await readAsset(match[1], site);
    const assets = [...files].filter(file => /\.(js|css|svg)$/.test(file));
    assert.equal(loaded.size, assets.length, 'Every built asset is reachable from the page');
    assert.ok([...loaded].some(url => /browser-worker/.test(url)), 'The calculation worker is part of the build');
    console.log(`Pages subpath direct hit and refresh passed; checked ${loaded.size} relative assets, the worker, and the CSP meta tag.`);
  } finally {
    close();
  }
}
