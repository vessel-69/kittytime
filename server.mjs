#!/usr/bin/env node
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase } from './src/db.mjs';
import { handleApiRequest } from './src/api.mjs';
import { handleWebRequest } from './src/web.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');

const STATIC_FILES = new Map([
  ['/assets/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/assets/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
  ['/assets/fonts/spline-sans.woff2', { file: 'fonts/spline-sans.woff2', type: 'font/woff2' }],
  ['/assets/images/dashboard-preview.png', { file: 'images/dashboard-preview.png', type: 'image/png' }],
]);

function requestOrigin(req) {
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() ||
    (req.socket.encrypted ? 'https' : 'http');
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

export function createApp(db, options = {}) {
  return http.createServer(async (req, res) => {
    const origin = options.origin || requestOrigin(req);
    let url;
    try {
      url = new URL(req.url, origin);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    let path = url.pathname;
    if (path.length > 1 && path.endsWith('/') && path !== '/api/hackatime/v1/') path = path.slice(0, -1);
    const method = (req.method || 'GET').toUpperCase();
    const nowSec = Math.floor(Date.now() / 1000);

    try {
      if (method === 'GET' && path === '/healthz') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (method === 'GET' && (STATIC_FILES.has(path) || /^\/assets\/images\/editor-icons\/[a-z0-9-]+\.png$/.test(path))) {
        let entry = STATIC_FILES.get(path);
        if (!entry) {
          const name = path.split('/').pop();
          entry = { file: `images/editor-icons/${name}`, type: 'image/png' };
        }
        const filePath = join(PUBLIC_DIR, entry.file);
        if (!filePath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Forbidden');
          return;
        }
        if (existsSync(filePath)) {
          const data = readFileSync(filePath);
          res.writeHead(200, {
            'Content-Type': entry.type,
            'Cache-Control': path.endsWith('.woff2') || path.includes('/editor-icons/')
              ? 'public, max-age=86400'
              : 'public, max-age=300',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'strict-origin-when-cross-origin',
          });
          res.end(data);
          return;
        }
      }

      if (method === 'GET' && path === '/assets/favicon.ico') {
        const svg = readFileSync(join(PUBLIC_DIR, 'favicon.svg'));
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end(svg);
        return;
      }

      const apiHandled = await handleApiRequest({ req, res, db, url, path, method, origin, nowSec });
      if (apiHandled) return;

      if (method === 'GET' || method === 'POST') {
        const webHandled = await handleWebRequest({ req, res, db, url, path, method, origin, nowSec });
        if (webHandled) return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      console.error(`[kittytime] ${method} ${path} failed:`, err);
      if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
      if (path.startsWith('/api/')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
      }
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const db = openDatabase(process.env.DATA_DIR || join(__dirname, 'data'));
  const server = createApp(db, { origin: process.env.PUBLIC_ORIGIN || undefined });
  server.listen(port, host, () => {
    console.log(`Kittytime listening on http://localhost:${port}`);
    console.log(`   Data directory: ${process.env.DATA_DIR || join(__dirname, 'data')}`);
    if (process.env.PUBLIC_ORIGIN) console.log(`   Public origin: ${process.env.PUBLIC_ORIGIN}`);
  });
  const shutdown = () => {
    server.close(() => {
      try { db.close(); } catch { /* ignore */ }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
