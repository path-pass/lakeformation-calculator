import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { mantineStaticCss } from './scripts/mantine-static-css.mjs';
import { contentSecurityPolicy } from './scripts/csp.mjs';

// The CSP goes only into the built page: the dev server injects inline styles that this policy would block.
function cspMeta() {
  return {
    name: 'csp-meta',
    apply: 'build',
    transformIndexHtml: html => html.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}">`),
  };
}

// base './' keeps every asset URL relative, so the same build works at a domain root and under a project subpath.
export default defineConfig({
  base: './',
  plugins: [react(), mantineStaticCss(), cspMeta()],
  worker: { format: 'es' },
  build: { outDir: 'dist', assetsInlineLimit: 0, modulePreload: { polyfill: false }, chunkSizeWarningLimit: 800 },
});
