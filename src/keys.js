'use strict';

const crypto = require('node:crypto');
const { db, logActivity } = require('./db');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const VALID_TYPES = new Set(['license', 'api', 'trial']);
const MAX_COUNT = 50;

function hashKey(plain) {
  return crypto.createHash('sha256').update(plain).digest('hex');
}

function randomSegment(length) {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  }
  return out;
}

/** Generate a nicely formatted, high-entropy key string. */
function makeKeyString(type) {
  const prefixType = (type || 'LIC').slice(0, 3).toUpperCase();
  return `WP-${prefixType}-${randomSegment(4)}-${randomSegment(4)}-${randomSegment(4)}-${randomSegment(4)}`;
}

function displayFor(plain) {
  return `${plain.slice(0, 9)}••••${plain.slice(-4)}`;
}

function normalizeExpiry({ days, expiresAt }) {
  const now = Date.now();
  if (expiresAt !== undefined && expiresAt !== null) {
    const ms = Number(expiresAt);
    if (!Number.isFinite(ms) || ms <= now) return { error: 'expiresAt must be a future timestamp (ms).' };
    return { expiresAt: ms };
  }
  if (days !== undefined && days !== null) {
    const d = Number(days);
    if (!Number.isInteger(d) || d < 1 || d > 3650) return { error: 'days must be an integer between 1 and 3650.' };
    return { expiresAt: now + d * 24 * 60 * 60 * 1000 };
  }
  return { expiresAt: null }; // never expires
}

/** Compute effective status from stored flags and time. */
function effectiveStatus(row, now = Date.now()) {
  if (row.status === 'revoked' || row.revoked_at) return 'revoked';
  if (row.expires_at && row.expires_at <= now) return 'expired';
  return row.status === 'active' ? 'active' : row.status;
}

function shapeKey(row, now = Date.now()) {
  const status = effectiveStatus(row, now);
  return {
    id: row.id,
    label: row.label,
    type: row.type,
    display: row.display,
    status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    note: row.note,
    daysRemaining: row.expires_at
      ? Math.max(0, Math.ceil((row.expires_at - now) / (24 * 60 * 60 * 1000)))
      : null,
  };
}

function generate({ userId, label, type = 'license', days, expiresAt, note, count = 1 }) {
  if (!VALID_TYPES.has(type)) return { error: `type must be one of: ${[...VALID_TYPES].join(', ')}.` };
  if (count === undefined || count === null) count = 1;
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    return { error: `count must be an integer between 1 and ${MAX_COUNT}.` };
  }
  const exp = normalizeExpiry({ days, expiresAt });
  if (exp.error) return { error: exp.error };

  const now = Date.now();
  const created = [];
  const insert = db.prepare(`INSERT INTO keys
    (id, user_id, label, type, key_hash, display, status, created_at, expires_at, last_used_at, revoked_at, note)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, NULL, NULL, ?)`);

  db.exec('BEGIN');
  try {
    for (let i = 0; i < count; i += 1) {
      const plain = makeKeyString(type);
      const id = crypto.randomUUID();
      const keyLabel = count > 1 ? `${label} #${i + 1}` : label;
      insert.run(id, userId, keyLabel, type, hashKey(plain), displayFor(plain), now, exp.expiresAt, note || null);
      created.push({ id, plain, ...shapeKey({
        id, user_id: userId, label: keyLabel, type, display: displayFor(plain),
        status: 'active', created_at: now, expires_at: exp.expiresAt,
        last_used_at: null, revoked_at: null, note: note || null,
      }, now) });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  logActivity(userId, 'key', `Generated ${count} key${count === 1 ? '' : 's'} (${type})`, now);
  return { keys: created };
}

function listKeys(userId, { status, type, search, page, limit, offset }) {
  let rows = db.prepare('SELECT * FROM keys WHERE user_id = ? ORDER BY created_at DESC').all(userId);
  const now = Date.now();
  if (status && status !== 'all') rows = rows.filter((r) => effectiveStatus(r, now) === status);
  if (type && type !== 'all') rows = rows.filter((r) => r.type === type);
  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter((r) => r.label.toLowerCase().includes(q) || r.display.toLowerCase().includes(q));
  }
  const total = rows.length;
  const items = rows.slice(offset, offset + limit).map((r) => shapeKey(r, now));
  return { items, total, page, limit, hasMore: offset + items.length < total };
}

function getKey(userId, id) {
  const row = db.prepare('SELECT * FROM keys WHERE id = ? AND user_id = ?').get(id, userId);
  return row ? shapeKey(row) : null;
}

function findByPlain(plain) {
  return db.prepare('SELECT * FROM keys WHERE key_hash = ?').get(hashKey(plain)) || null;
}

function updateKey(userId, id, patch) {
  const row = db.prepare('SELECT * FROM keys WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) return null;
  const now = Date.now();

  if (patch.label !== undefined) {
    db.prepare('UPDATE keys SET label = ? WHERE id = ?').run(String(patch.label).slice(0, 120), id);
  }
  if (patch.note !== undefined) {
    db.prepare('UPDATE keys SET note = ? WHERE id = ?').run(patch.note ? String(patch.note).slice(0, 500) : null, id);
  }
  if (patch.expiresAt !== undefined || patch.days !== undefined) {
    const exp = normalizeExpiry(patch);
    if (exp.error) return { error: exp.error };
    db.prepare('UPDATE keys SET expires_at = ?, status = CASE WHEN status = \'expired\' THEN \'active\' ELSE status END WHERE id = ?')
      .run(exp.expiresAt, id);
  }
  logActivity(userId, 'key', `Updated key "${row.label}"`, now);
  return getKey(userId, id);
}

function revokeKey(userId, id) {
  const row = db.prepare('SELECT * FROM keys WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) return null;
  if (row.revoked_at) return shapeKey(row);
  db.prepare("UPDATE keys SET status = 'revoked', revoked_at = ? WHERE id = ?").run(Date.now(), id);
  logActivity(userId, 'key', `Revoked key "${row.label}"`);
  return getKey(userId, id);
}

function deleteKey(userId, id) {
  const row = db.prepare('SELECT * FROM keys WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) return null;
  db.prepare('DELETE FROM keys WHERE id = ?').run(id);
  logActivity(userId, 'key', `Deleted key "${row.label}"`);
  return true;
}

function stats(userId) {
  const now = Date.now();
  const rows = db.prepare('SELECT * FROM keys WHERE user_id = ?').all(userId);
  const result = { total: rows.length, active: 0, expired: 0, revoked: 0, expiringSoon: 0 };
  for (const r of rows) {
    const s = effectiveStatus(r, now);
    result[s] += 1;
    if (s === 'active' && r.expires_at && r.expires_at - now <= 7 * 24 * 60 * 60 * 1000) result.expiringSoon += 1;
  }
  return result;
}

module.exports = {
  VALID_TYPES, MAX_COUNT, hashKey, generate, listKeys, getKey, findByPlain,
  updateKey, revokeKey, deleteKey, stats, effectiveStatus, shapeKey,
};
