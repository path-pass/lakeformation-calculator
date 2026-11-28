// A loopback server for the built site (dist/) under the GitHub Pages project subpath, used by the smoke test
// and the browser check. Only files that exist in dist/ are served.
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';

export const base = '/lakeformation-calculator/';
const directory = new URL('../dist/', import.meta.url);
const media = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', json: 'application/json' };

export async function serveDist(port = Number(process.env.LF_SIM_PORT ?? 0)) {
  const files = new Set((await readdir(directory, { recursive: true })).map(name => name.split('\\').join('/')));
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
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { files, origin, site: new URL(base, origin), close: () => server.close() };
}
