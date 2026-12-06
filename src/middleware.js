'use strict';

const config = require('./config');
const { fail } = require('./responses');
const { verifyAccess } = require('./security');
const { getUserById } = require('./db');
const { rateLimit } = require('./security');

const MAX_BODY_BYTES = 256 * 1024;

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.env === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  return next();
}

function cors(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    // Reflect only same-origin / localhost origins; never wildcard with credentials.
    let allowed = false;
    try {
      const u = new URL(origin);
      const host = u.hostname;
      allowed = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
        || host === req.headers.host?.split(':')[0];
    } catch { /* ignore malformed origin */ }
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.statusCode = 204;
    res.end();
    return;
  }
  return next();
}

function jsonBody(req, res, next) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return next();
  const contentType = req.headers['content-type'] || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    req.parsedBody = {};
    return next();
  }
  let size = 0;
  let oversized = false;
  const chunks = [];
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      oversized = true;
      return; // drain the rest of the stream instead of killing the socket
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (oversized) {
      return next(fail(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${MAX_BODY_BYTES} bytes.`));
    }
    if (size === 0) {
      req.parsedBody = {};
      return next();
    }
    try {
      const text = Buffer.concat(chunks).toString('utf8');
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Body must be a JSON object');
      }
      req.parsedBody = parsed;
      return next();
    } catch {
      return next(fail(400, 'BAD_REQUEST', 'Malformed JSON request body.'));
    }
  });
  req.on('error', () => next(fail(400, 'BAD_REQUEST', 'Could not read request body.')));
}

function auth(ctx) {
  const header = ctx.req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) throw fail(401, 'UNAUTHORIZED', 'A Bearer access token is required.');
  const payload = verifyAccess(match[1]);
  if (!payload) {
    // Distinguish expired from invalid for the client refresh flow.
    const unsafe = require('./security').decodeAccessUnsafe(match[1]);
    if (unsafe && unsafe.exp && unsafe.exp * 1000 <= Date.now()) {
      throw fail(401, 'TOKEN_EXPIRED', 'The access token has expired.', { expiresAt: unsafe.exp * 1000 });
    }
    throw fail(401, 'TOKEN_INVALID', 'The access token is invalid.');
  }
  const user = getUserById(payload.sub);
  if (!user) throw fail(401, 'TOKEN_INVALID', 'The account no longer exists.');
  ctx.user = user;
  ctx.token = payload;
}

function loginRateLimit(ctx) {
  const ip = clientIp(ctx.req);
  const result = rateLimit(`login:${ip}`, config.loginMaxAttempts, config.loginWindowMs);
  ctx.rateInfo = result;
  if (!result.allowed) {
    throw fail(429, 'TOO_MANY_REQUESTS', 'Too many sign-in attempts. Try again later.', {
      retryAfterMs: result.resetAt - Date.now(),
    });
  }
}

function clientIp(req) {
  if (config.trustProxy) {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

module.exports = { securityHeaders, cors, jsonBody, auth, loginRateLimit, clientIp, MAX_BODY_BYTES };
