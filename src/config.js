'use strict';

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function boolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
}

const config = {
  env: process.env.NODE_ENV || 'development',
  host: process.env.HOST || '0.0.0.0',
  port: intEnv('PORT', 3100),

  // Secret used to sign access tokens (HS256). Override in production.
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me-please-32chars-minimum',
  accessTtlSeconds: intEnv('ACCESS_TTL', 15 * 60), // 15 minutes
  refreshTtlSeconds: intEnv('REFRESH_TTL', 7 * 24 * 60 * 60), // 7 days

  // Password hashing (scrypt) cost. N must be a power of two.
  scryptN: 1 << 14,
  scryptR: 8,
  scryptP: 1,
  scryptKeyLength: 32,

  dbPath: process.env.DB_PATH || path.join(ROOT, 'data', 'panel.db'),
  publicDir: path.join(ROOT, 'public'),

  // Login brute-force protection (per IP, in-memory).
  loginMaxAttempts: intEnv('LOGIN_MAX_ATTEMPTS', 10),
  loginWindowMs: intEnv('LOGIN_WINDOW_MS', 15 * 60 * 1000),

  trustProxy: boolEnv('TRUST_PROXY', false),
  seedDemoUser: boolEnv('SEED_DEMO_USER', true),
  demoEmail: 'admin@example.com',
  demoPassword: 'Admin123!',
};

module.exports = config;
