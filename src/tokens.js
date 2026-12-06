'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { db } = require('./db');
const { randomToken, hashToken, signAccess } = require('./security');

/**
 * Issue a fresh access/refresh token pair for a user.
 * Only the hash of the refresh token is persisted; the raw token is returned once.
 */
function issuePair(user) {
  const access = signAccess({ sub: user.id, email: user.email });

  const rawRefresh = randomToken(32);
  const now = Date.now();
  const expiresAt = now + config.refreshTtlSeconds * 1000;
  db.prepare(`INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, NULL)`)
    .run(crypto.randomUUID(), user.id, hashToken(rawRefresh), expiresAt, now);

  return {
    accessToken: access.token,
    refreshToken: rawRefresh,
    tokenType: 'Bearer',
    expiresIn: access.expiresIn,
    expiresAt: access.expiresAt,
    refreshExpiresIn: config.refreshTtlSeconds,
    refreshExpiresAt: expiresAt,
  };
}

/**
 * Rotate a refresh token. Old token is revoked, a new pair is issued.
 * Throws on invalid/expired/revoked tokens via the caller mapping.
 */
function rotate(rawRefresh) {
  if (typeof rawRefresh !== 'string' || rawRefresh.length < 20) return null;
  const hash = hashToken(rawRefresh);
  const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(hash);
  const now = Date.now();

  if (!row || row.revoked_at || row.expires_at <= now) return null;

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!user) return null;

  // Revoke the presented token (rotation).
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?').run(now, row.id);
  return issuePair(user);
}

function revoke(rawRefresh) {
  if (typeof rawRefresh !== 'string') return false;
  const hash = hashToken(rawRefresh);
  const info = db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .run(Date.now(), hash);
  return info.changes > 0;
}

function revokeAllForUser(userId) {
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
    .run(Date.now(), userId);
}

module.exports = { issuePair, rotate, revoke, revokeAllForUser };
