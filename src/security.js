'use strict';

const crypto = require('node:crypto');
const config = require('./config');

/* ------------------------------- passwords ------------------------------- */

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, config.scryptKeyLength, {
    N: config.scryptN, r: config.scryptR, p: config.scryptP,
  });
  return `scrypt$N=${config.scryptN},r=${config.scryptR},p=${config.scryptP}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 4 || parts[0] !== 'scrypt') return false;
    const params = {};
    for (const piece of parts[1].split(',')) {
      const [k, v] = piece.split('=');
      params[k] = Number.parseInt(v, 10);
    }
    const salt = Buffer.from(parts[2], 'base64');
    const expected = Buffer.from(parts[3], 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: params.N, r: params.r, p: params.p,
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/* --------------------------------- tokens -------------------------------- */

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function signAccess(payload) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = {
    ...payload,
    iat: now,
    exp: now + config.accessTtlSeconds,
    type: 'access',
  };
  const head = b64url(JSON.stringify(header));
  const data = b64url(JSON.stringify(body));
  const signature = crypto.createHmac('sha256', config.jwtSecret)
    .update(`${head}.${data}`).digest('base64url');
  const token = `${head}.${data}.${signature}`;
  return { token, payload: body, expiresAt: body.exp * 1000, expiresIn: config.accessTtlSeconds };
}

function verifyAccess(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [head, data, signature] = parts;
  let expectedSig;
  try {
    expectedSig = crypto.createHmac('sha256', config.jwtSecret)
      .update(`${head}.${data}`).digest('base64url');
  } catch {
    return null;
  }
  const a = Buffer.from(signature);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (payload.type !== 'access') return null;
  if (!payload.exp || payload.exp * 1000 <= Date.now()) return null;
  return payload;
}

function decodeAccessUnsafe(token) {
  try {
    const [, data] = token.split('.');
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/* ------------------------------ rate limit ------------------------------- */

const attempts = new Map();

function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now > entry.resetAt) {
    attempts.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: max - 1, resetAt: now + windowMs };
  }
  entry.count += 1;
  const allowed = entry.count <= max;
  return { allowed, remaining: Math.max(0, max - entry.count), resetAt: entry.resetAt };
}

function clearRateLimit(key) {
  attempts.delete(key);
}

// Periodically drop stale entries so the map does not grow unbounded.
const cleaner = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (now > v.resetAt) attempts.delete(k);
}, 10 * 60 * 1000);
cleaner.unref();

module.exports = {
  hashPassword,
  verifyPassword,
  signAccess,
  verifyAccess,
  decodeAccessUnsafe,
  randomToken,
  hashToken,
  rateLimit,
  clearRateLimit,
};
