'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashPassword } = require('./security');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  revoked_at  INTEGER
);

CREATE TABLE IF NOT EXISTS keys (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'license',
  key_hash    TEXT NOT NULL UNIQUE,
  display     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active',
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER,
  last_used_at INTEGER,
  revoked_at  INTEGER,
  note        TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme           TEXT NOT NULL DEFAULT 'dark',
  language        TEXT NOT NULL DEFAULT 'en',
  notifications   INTEGER NOT NULL DEFAULT 1,
  two_factor      INTEGER NOT NULL DEFAULT 0,
  session_timeout INTEGER NOT NULL DEFAULT 900,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS activity (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keys_user ON keys(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);
`);

function defaultSettings(userId, now = Date.now()) {
  db.prepare(`INSERT OR IGNORE INTO settings
    (user_id, theme, language, notifications, two_factor, session_timeout, updated_at)
    VALUES (?, 'dark', 'en', 1, 0, 900, ?)`).run(userId, now);
}

function createUser({ email, name, password, role = 'member' }) {
  const now = Date.now();
  const id = crypto.randomUUID();
  const passwordHash = hashPassword(password);
  db.prepare(`INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, email.toLowerCase(), name, passwordHash, role, now, now);
  defaultSettings(id, now);
  logActivity(id, 'account', 'Account created', now);
  return getUserById(id);
}

function getUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

function getUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email) || null;
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
  };
}

function getSettings(userId) {
  return db.prepare('SELECT * FROM settings WHERE user_id = ?').get(userId) || null;
}

function logActivity(userId, type, message, createdAt = Date.now()) {
  db.prepare('INSERT INTO activity (id, user_id, type, message, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, type, message, createdAt);
}

function listActivity(userId, limit = 10) {
  return db.prepare(`SELECT id, type, message, created_at FROM activity
    WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`).all(userId, limit)
    .map((a) => ({ id: a.id, type: a.type, message: a.message, createdAt: a.created_at }));
}

function seedDemo() {
  if (!config.seedDemoUser) return;
  const existing = getUserByEmail(config.demoEmail);
  if (!existing) {
    createUser({
      email: config.demoEmail,
      name: 'Demo Admin',
      password: config.demoPassword,
      role: 'admin',
    });
    console.log(`[seed] demo user -> ${config.demoEmail} / ${config.demoPassword}`);
  }
}

seedDemo();

module.exports = {
  db,
  createUser,
  getUserById,
  getUserByEmail,
  publicUser,
  defaultSettings,
  getSettings,
  logActivity,
  listActivity,
};
