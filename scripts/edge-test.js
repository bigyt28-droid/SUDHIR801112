'use strict';

/**
 * Edge-case tests: access-token expiry mapping and login rate limiting.
 * Starts an isolated short-lived server on its own db so it cannot disturb
 * the main instance. Run: node scripts/edge-test.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PORT = process.env.EDGE_PORT || '3101';
const BASE = `http://127.0.0.1:${PORT}`;
const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wp-edge-')), 'edge.db');

let pass = 0;
let fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass += 1; console.log(`  ok  ${label}`); }
  else { fail += 1; console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

async function waitReady(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not become ready');
}

async function call(pathname, { method = 'GET', body, token, forwarded } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (forwarded) headers['X-Forwarded-For'] = forwarded;
  const res = await fetch(`${BASE}${pathname}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}

(async () => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT, ACCESS_TTL: '2', TRUST_PROXY: 'true', DB_PATH: dbPath },
    stdio: 'ignore',
  });
  try {
    await waitReady();
    console.log('Edge tests (TTL=2s, trust proxy)\n');

    const login = await call('/api/auth/login', { method: 'POST', body: { email: 'admin@example.com', password: 'Admin123!' } });
    check('login ok', login.status === 200, login.text);
    const { accessToken, refreshToken } = login.json.data.tokens;

    let r = await call('/api/auth/me', { token: accessToken });
    check('token valid immediately', r.status === 200, r.text);

    await new Promise((r2) => setTimeout(r2, 2300));
    r = await call('/api/auth/me', { token: accessToken });
    check('expired access token → 401 TOKEN_EXPIRED', r.status === 401 && r.json?.error?.code === 'TOKEN_EXPIRED', r.text);
    check('expiry carries expiresAt data', typeof r.json?.error?.details?.expiresAt === 'number', r.text);

    r = await call('/api/auth/refresh', { method: 'POST', body: { refreshToken } });
    check('refresh still works after access expiry', r.status === 200 && !!r.json?.data?.tokens?.accessToken, r.text);

    const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
    for (let i = 0; i < 11; i += 1) {
      r = await call('/api/auth/login', {
        method: 'POST', forwarded: ip,
        body: { email: 'admin@example.com', password: 'definitely-wrong' },
      });
    }
    check('12th login from one IP → 429 TOO_MANY_REQUESTS', r.status === 429 && r.json?.error?.code === 'TOO_MANY_REQUESTS', r.text);
    check('429 includes retryAfterMs', typeof r.json?.error?.details?.retryAfterMs === 'number', r.text);

    const otherIp = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    r = await call('/api/auth/login', {
      method: 'POST', forwarded: otherIp,
      body: { email: 'admin@example.com', password: 'Admin123!' },
    });
    check('a different IP can still sign in', r.status === 200, r.text);

    console.log(`\n${pass} passed, ${fail} failed`);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
