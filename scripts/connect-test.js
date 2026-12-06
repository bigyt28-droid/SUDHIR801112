'use strict';

/** Tests for the /connect endpoint. Requires a running server. */
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.BASE_URL || `http://127.0.0.1:${process.env.PORT || 3100}`;
const STORE = path.join(__dirname, '..', 'data', 'connect.json');
const KEY = '2160H-SUDHIR801112-3GIV7G';
let pass = 0;
let fail = 0;

function check(label, condition, detail = '') {
  if (condition) { pass += 1; console.log(`  ok  ${label}`); }
  else { fail += 1; console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

async function call(pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}

(async () => {
  const backup = fs.existsSync(STORE) ? fs.readFileSync(STORE) : null;
  console.log(`Connect tests → ${BASE}\n`);
  try {
    let r = await call('/connect');
    check('GET /connect health', r.status === 200 && r.json?.ok === true && r.json?.status === true && r.json?.message === 'Connect Service Active', r.text);

    r = await call('/connect', { method: 'POST', body: { key: KEY } });
    check('missing device_id → reason device', r.status === 200 && r.json?.reason === 'device' && r.json?.message === 'Device ID is missing' && r.json?.ok === false && r.json?.status === false, r.text);

    r = await call('/connect', { method: 'POST', body: { device_id: 'device-1', key: 'NOPE-0000' } });
    check('bad key → reason invalid', r.json?.reason === 'invalid' && r.json?.message === 'Invalid or expired license key', r.text);

    const device = `test-device-${Date.now()}`;
    r = await call('/connect', { method: 'POST', body: { key: KEY, device_id: device } });
    const j = r.json || {};
    const required = ['ok', 'status', 'success', 'valid', 'reason', 'message', 'real', 'token', 'access_token', 'session', 'auth', 'key', 'license', 'device_id', 'modname', 'mod_status', 'credit', 'expiry', 'expires', 'exp', 'expired_date', 'device', 'rng', 'plan', 'vip', 'data'];
    check('valid key → full success payload', r.status === 200 && required.every((k) => Object.prototype.hasOwnProperty.call(j, k)), r.text);
    check('success fields correct', j.ok === true && j.status === true && j.success === true && j.valid === true && j.reason === 'ok' && j.message === 'ok', r.text);
    check('tokens are 32-hex and distinct', [j.token, j.access_token, j.session, j.auth].every((t) => /^[0-9a-f]{32}$/.test(t)) && new Set([j.token, j.access_token, j.session, j.auth]).size === 4, r.text);
    check('key/license/device echoed', j.key === KEY && j.license === KEY && j.device_id === device, r.text);
    check('expiry triple + formatted date', j.expiry === 1804289406 && j.expires === j.expiry && j.exp === j.expiry && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(j.expired_date), r.text);
    check('mod metadata', j.modname === 'VIP TIGER' && j.mod_status === 'Active' && j.credit === 'GAMER' && j.plan === 'VIP' && j.vip === true && j.device === 1, r.text);
    check('data duplicates all top-level fields', required.filter((k) => k !== 'data').every((k) => j.data?.[k] === j[k]), r.text);

    r = await call('/connect', { method: 'POST', body: { key: KEY, device_id: device } });
    check('same device reconnects successfully', r.json?.ok === true, r.text);

    r = await call('/connect', { method: 'POST', body: { key: KEY, device_id: `${device}-other` } });
    check('second device → device_limit', r.json?.reason === 'device_limit' && r.json?.message === 'Device limit reached (1 device only).', r.text);

    // Inject an expired key into the store and verify the expired branch.
    const store = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    store.keys.push({ key: 'EXPIRED-TEST-0001', active: true, expiresAt: 1000000000, deviceLimit: 1, plan: 'VIP', modname: 'VIP TIGER', credit: 'GAMER' });
    fs.writeFileSync(STORE, JSON.stringify(store, null, 2));
    r = await call('/connect', { method: 'POST', body: { key: 'EXPIRED-TEST-0001', device_id: device } });
    check('expired key → reason expired', r.json?.reason === 'expired' && r.json?.message === 'License expired', r.text);

    console.log(`\n${pass} passed, ${fail} failed`);
  } finally {
    if (backup) fs.writeFileSync(STORE, backup);
    else if (fs.existsSync(STORE)) fs.unlinkSync(STORE);
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
