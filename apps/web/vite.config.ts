import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import type { Connect, Plugin } from 'vite';
// The customer's and the courier's pages are their own document (pedir.html), as the API serves
// them in production.
const publicPages: Connect.NextHandleFunction = (req, _res, next) => {
  if (/^\/(pedir|entrega)\//.test(req.url || '')) req.url = '/pedir.html';
  // The page of the televisions with the promotions.
  if (/^\/tv\/?(\?|$)/.test(req.url || '')) req.url = '/tv.html';
  next();
};
const pedir: Plugin = {
  name: 'pedir',
  enforce: 'post',
  configureServer: (server) => void server.middlewares.use(publicPages),
  configurePreviewServer: (server) => void server.middlewares.use(publicPages),
  // Customers must not be offered the staff application to install.
  transformIndexHtml: {
    order: 'post',
    handler: (html, context) =>
      /(pedir|tv)\.html$/.test(context.path)
        ? html.replace(/<link rel="manifest"[^>]*>/, '')
        : html,
  },
};
// The runtime and the model that remove the background of a photo weigh 19 MB, and 8 compressed. The
// API sends the compressed copy (see server.ts).
const compressed: Plugin = {
  name: 'compressed',
  apply: 'build',
  async writeBundle({ dir }) {
    const assets = resolve(dir!, 'assets');
    for (const name of await readdir(assets))
      if (/\.(wasm|onnx)$/.test(name))
        await writeFile(`${assets}/${name}.gz`, gzipSync(await readFile(`${assets}/${name}`)));
  },
};
export default defineConfig({
  root: 'apps/web',
  envDir: '../..',
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      manifest: {
        name: 'Mostrador 2.0',
        short_name: 'Mostrador',
        lang: 'es',
        theme_color: '#111827',
        background_color: '#f3f4f6',
        display: 'standalone',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        globIgnores: ['pedir.html', 'assets/pedir-*', 'tv.html', 'assets/tv-*'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [
          /^\/(pedir|entrega)\//,
          /^\/tv\/?$/,
          /^\/api\//,
          /^\/mcp$/,
          /^\/\.well-known\//,
        ],
        runtimeCaching: [],
      },
    }),
    pedir,
    compressed,
  ],
  worker: { format: 'es' },
  build: {
    rollupOptions: {
      input: [
        resolve(import.meta.dirname, 'index.html'),
        resolve(import.meta.dirname, 'pedir.html'),
        resolve(import.meta.dirname, 'tv.html'),
      ],
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/mcp': 'http://127.0.0.1:8080',
      '/.well-known': 'http://127.0.0.1:8080',
    },
  },
  preview: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/mcp': 'http://127.0.0.1:8080',
      '/.well-known': 'http://127.0.0.1:8080',
    },
  },
});
