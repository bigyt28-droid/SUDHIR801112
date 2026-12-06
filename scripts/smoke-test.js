'use strict';

/**
 * End-to-end API smoke test. Run against a running server:
 *   PORT=3100 node scripts/smoke-test.js
 */
const BASE = process.env.BASE_URL || `http://127.0.0.1:${process.env.PORT || 3100}`;
let pass = 0;
let fail = 0;

function check(label, condition, detail = '') {
  if (condition) { pass += 1; console.log(`  ok  ${label}`); }
  else { fail += 1; console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

async function call(path, { method = 'GET', body, token, raw } = {}) {
  const headers = {};
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}

(async () => {
  console.log(`Smoke test → ${BASE}\n`);

  let r = await call('/api/health');
  check('health 200', r.status === 200 && r.json?.data?.status === 'ok', r.text);

  r = await call('/api/auth/login', { method: 'POST', body: { email: 'admin@example.com', password: 'wrong' } });
  check('login wrong password → 401 INVALID_CREDENTIALS', r.status === 401 && r.json?.error?.code === 'INVALID_CREDENTIALS', r.text);

  r = await call('/api/auth/login', { method: 'POST', body: { email: 'bad-email', password: 'x' } });
  check('login bad email → 400 VALIDATION_ERROR with details', r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && Array.isArray(r.json.error.details), r.text);

  r = await call('/api/auth/login', { method: 'POST', body: { email: 'admin@example.com', password: 'Admin123!' } });
  check('login → 200 tokens with expiry', r.status === 200 && !!r.json?.data?.tokens?.accessToken && r.json.data.tokens.expiresAt > Date.now(), r.text);
  const tokens = r.json?.data?.tokens || {};
  const access = tokens.accessToken;
  const refresh = tokens.refreshToken;

  r = await call('/api/auth/me');
  check('me without token → 401 UNAUTHORIZED', r.status === 401 && r.json?.error?.code === 'UNAUTHORIZED', r.text);

  r = await call('/api/auth/me', { token: 'not.a.jwt' });
  check('me with malformed token → 401 TOKEN_INVALID', r.status === 401 && r.json?.error?.code === 'TOKEN_INVALID', r.text);

  r = await call('/api/auth/me', { token: access });
  check('me with valid token → 200 with token expiry data', r.status === 200 && r.json?.data?.token?.expiresAt > Date.now(), r.text);

  r = await call('/api/keys/generate', { method: 'POST', token: access, body: { label: 'bad', type: 'nope', days: 5 } });
  check('generate invalid type → 400 VALIDATION_ERROR', r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR', r.text);

  r = await call('/api/keys/generate', { method: 'POST', token: access, body: { label: 'Smoke key', type: 'license', days: 7, count: 2 } });
  check('generate 2 keys → 201 with plaintext + expiry', r.status === 201 && r.json?.data?.count === 2 && r.json.data.keys[0].plain.startsWith('WP-') && r.json.data.keys[0].expiresAt > Date.now(), r.text);
  const keys = r.json?.data?.keys || [];
  const first = keys[0];

  r = await call('/api/keys?limit=1&status=active', { token: access });
  check('list keys → 200 paginated meta', r.status === 200 && r.json?.meta?.total >= 2 && Array.isArray(r.json.data), r.text);

  r = await call('/api/keys/summary', { token: access });
  check('key summary → 200 with counters', r.status === 200 && typeof r.json?.data?.active === 'number', r.text);

  r = await call(`/api/keys/${first.id}`, { token: access });
  check('get key → 200', r.status === 200 && r.json?.data?.label === first.label, r.text);

  r = await call('/api/keys/does-not-exist', { token: access });
  check('get missing key → 404 NOT_FOUND', r.status === 404 && r.json?.error?.code === 'NOT_FOUND', r.text);

  r = await call(`/api/keys/${first.id}`, { method: 'PATCH', token: access, body: { label: 'Renamed key', days: 30 } });
  check('patch key label + expiry → 200', r.status === 200 && r.json?.data?.label === 'Renamed key' && r.json.data.expiresAt > first.expiresAt, r.text);

  r = await call('/api/keys/verify', { method: 'POST', token: access, body: { key: first.plain } });
  check('verify active key → valid:true', r.status === 200 && r.json?.data?.valid === true, r.text);

  r = await call(`/api/keys/${first.id}/revoke`, { method: 'POST', token: access });
  check('revoke key → 200 status revoked', r.status === 200 && r.json?.data?.status === 'revoked', r.text);

  r = await call('/api/keys/verify', { method: 'POST', token: access, body: { key: first.plain } });
  check('verify revoked key → valid:false reason revoked', r.status === 200 && r.json?.data?.valid === false && r.json.data.reason === 'revoked', r.text);

  r = await call(`/api/keys/${first.id}`, { method: 'DELETE', token: access });
  check('delete key → 204 empty body', r.status === 204 && r.text === '', r.text);

  r = await call('/api/settings', { token: access });
  check('get settings → 200', r.status === 200 && r.json?.data?.theme, r.text);

  r = await call('/api/settings', { method: 'PATCH', token: access, body: { theme: 'neon' } });
  check('patch invalid theme → 400', r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR', r.text);

  r = await call('/api/settings', { method: 'PATCH', token: access, body: { theme: 'light', twoFactor: true, sessionTimeout: 1800 } });
  check('patch settings → 200 reflected', r.status === 200 && r.json?.data?.theme === 'light' && r.json.data.twoFactor === true, r.text);

  r = await call('/api/profile', { token: access });
  check('get profile → 200', r.status === 200 && r.json?.data?.user?.email, r.text);

  r = await call('/api/profile', { method: 'PATCH', token: access, body: { name: 'Demo Admin', email: 'admin@example.com' } });
  check('patch profile → 200', r.status === 200 && r.json?.data?.user?.name === 'Demo Admin', r.text);

  r = await call('/api/profile/password', { method: 'POST', token: access, body: { currentPassword: 'wrong', newPassword: 'NewPass123!' } });
  check('password wrong current → 401 INVALID_CREDENTIALS', r.status === 401 && r.json?.error?.code === 'INVALID_CREDENTIALS', r.text);

  r = await call('/api/auth/refresh', { method: 'POST', body: { refreshToken: refresh } });
  check('refresh rotation → 200 fresh pair', r.status === 200 && r.json?.data?.tokens?.accessToken && r.json.data.tokens.refreshToken !== refresh, r.text);
  const rotated = r.json?.data?.tokens || {};

  r = await call('/api/auth/refresh', { method: 'POST', body: { refreshToken: refresh } });
  check('reuse old refresh → 401 REFRESH_INVALID', r.status === 401 && r.json?.error?.code === 'REFRESH_INVALID', r.text);

  r = await call('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'garbage' } });
  check('malformed refresh → 401 REFRESH_INVALID', r.status === 401 && r.json?.error?.code === 'REFRESH_INVALID', r.text);

  r = await call('/api/auth/login', { method: 'POST', body: undefined, raw: '{bad json' });
  check('malformed JSON → 400 BAD_REQUEST', r.status === 400 && r.json?.error?.code === 'BAD_REQUEST', r.text);

  r = await call('/api/auth/login', { method: 'POST', raw: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(300000) }) });
  check('oversized body → 413 PAYLOAD_TOO_LARGE', r.status === 413 && r.json?.error?.code === 'PAYLOAD_TOO_LARGE', r.text.slice(0, 120));

  r = await call('/api/nope', { token: rotated.accessToken });
  check('unknown API route → 404 NOT_FOUND', r.status === 404 && r.json?.error?.code === 'NOT_FOUND', r.text);

  r = await call('/api/auth/logout', { method: 'POST', token: rotated.accessToken });
  check('logout → 204', r.status === 204, r.text);

  r = await call('/api/auth/refresh', { method: 'POST', body: { refreshToken: rotated.refreshToken } });
  check('refresh after logout → 401 REFRESH_INVALID', r.status === 401 && r.json?.error?.code === 'REFRESH_INVALID', r.text);

  r = await call('/');
  check('SPA index served', r.status === 200 && r.text.includes('Nexus Panel'), r.text.slice(0, 80));
  r = await call('/app.js');
  check('app.js served as JS', r.status === 200 && r.text.includes('boot()'), r.text.slice(0, 80));
  r = await call('/styles.css');
  check('styles.css served', r.status === 200 && r.text.includes('--accent'), r.text.slice(0, 80));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
