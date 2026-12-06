'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./src/config');
const Router = require('./src/router');
const { securityHeaders, cors, jsonBody } = require('./src/middleware');
const { error, fail, send } = require('./src/responses');

const router = new Router();
router.use(securityHeaders);
router.use(cors);
router.use(jsonBody);

require('./src/routes/auth')(router);
require('./src/routes/dashboard')(router);
require('./src/routes/keys')(router);
require('./src/routes/profile')(router);
require('./src/routes/settings')(router);

// Liveness/readiness probe (unauthenticated, minimal data).
router.get('/api/health', () => ({
  data: { status: 'ok', uptime: process.uptime(), timestamp: Date.now(), version: '1.0.0' },
}));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(config.publicDir, safe);
  if (!filePath.startsWith(config.publicDir)) {
    return error(res, fail(403, 'FORBIDDEN', 'Access denied.'));
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (!path.extname(rel)) filePath = path.join(config.publicDir, 'index.html');
    else return error(res, fail(404, 'NOT_FOUND', 'File not found.'));
  }
  if (!fs.existsSync(filePath)) return error(res, fail(404, 'NOT_FOUND', 'File not found.'));

  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache');
  return fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return error(res, fail(400, 'BAD_REQUEST', 'Invalid request URL.'));
  }

  if (url.pathname.startsWith('/api/')) {
    // JSON body parsing/headers happen inside the router middleware chain.
    return router.handle(req, res);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return error(res, fail(405, 'NOT_FOUND', 'Method not allowed.'));
  }
  return serveStatic(req, res, url.pathname);
});

server.requestTimeout = 30_000;
server.headersTimeout = 35_000;
server.listen(config.port, config.host, () => {
  console.log(`Web panel listening on http://${config.host}:${config.port}`);
  console.log(`Environment: ${config.env} | DB: ${config.dbPath}`);
});

function shutdown() {
  console.log('\nShutting down…');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, router };
