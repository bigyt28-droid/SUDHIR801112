'use strict';

const { fail } = require('../responses');
const { requireObject, email, password, name } = require('../validators');
const { getUserByEmail, getUserById, createUser, publicUser, logActivity } = require('../db');
const { verifyPassword, clearRateLimit, decodeAccessUnsafe } = require('../security');
const { issuePair, rotate, revokeAllForUser } = require('../tokens');
const { clientIp } = require('../middleware');

function register(ctx) {
  const body = requireObject(ctx.body);
  const mail = email(body.email);
  const pass = password(body.password);
  const displayName = name(body.name || mail.split('@')[0]);

  if (getUserByEmail(mail)) throw fail(409, 'CONFLICT', 'An account with that email already exists.');

  const user = createUser({ email: mail, name: displayName, password: pass });
  clearRateLimit(`login:${clientIp(ctx.req)}`);
  logActivity(user.id, 'auth', 'Registered new account');
  return { status: 201, data: { user: publicUser(user), tokens: issuePair(user) } };
}

function login(ctx) {
  const body = requireObject(ctx.body);
  const mail = email(body.email);
  const pass = typeof body.password === 'string' ? body.password : '';

  const user = getUserByEmail(mail);
  // Always run a hash to reduce user-enumeration timing differences.
  const stored = user ? user.password_hash : '$scrypt$N=16384,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const valid = verifyPassword(pass, stored);
  if (!user || !valid) throw fail(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');

  clearRateLimit(`login:${clientIp(ctx.req)}`);
  logActivity(user.id, 'auth', 'Signed in');
  return { data: { user: publicUser(user), tokens: issuePair(user) } };
}

function refresh(ctx) {
  const body = requireObject(ctx.body);
  const token = body.refreshToken;
  if (typeof token !== 'string' || !token) {
    throw fail(400, 'VALIDATION_ERROR', 'refreshToken is required.', [{ field: 'refreshToken', message: 'Required.' }]);
  }
  const pair = rotate(token);
  if (!pair) throw fail(401, 'REFRESH_INVALID', 'The refresh token is invalid, expired, or already used.');
  const user = getUserById(decodeAccessUnsafe(pair.accessToken).sub);
  return { data: { user: publicUser(user), tokens: pair } };
}

function logout(ctx) {
  revokeAllForUser(ctx.user.id);
  logActivity(ctx.user.id, 'auth', 'Signed out');
  return { status: 204 };
}

function me(ctx) {
  const settings = require('../db').getSettings(ctx.user.id);
  return { data: {
    user: publicUser(ctx.user),
    settings: settings ? {
      theme: settings.theme,
      language: settings.language,
      notifications: Boolean(settings.notifications),
      twoFactor: Boolean(settings.two_factor),
      sessionTimeout: settings.session_timeout,
    } : null,
    token: {
      subject: ctx.token.sub,
      issuedAt: ctx.token.iat * 1000,
      expiresAt: ctx.token.exp * 1000,
    },
  } };
}

module.exports = function registerAuthRoutes(router) {
  router.post('/api/auth/register', { rate: true }, register);
  router.post('/api/auth/login', { rate: true }, login);
  router.post('/api/auth/refresh', { rate: true }, refresh);
  router.post('/api/auth/logout', { auth: true }, logout);
  router.get('/api/auth/me', { auth: true }, me);
};
