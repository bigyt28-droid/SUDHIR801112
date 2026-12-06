'use strict';

const { fail } = require('../responses');
const { requireObject, email, name } = require('../validators');
const { db, getUserById, getUserByEmail, publicUser, logActivity } = require('../db');
const { hashPassword, verifyPassword } = require('../security');
const { revokeAllForUser } = require('../tokens');

function get(ctx) {
  return { data: { user: publicUser(ctx.user) } };
}

function update(ctx) {
  const body = requireObject(ctx.body);
  const patch = {};
  if (body.name !== undefined) patch.name = name(body.name);
  if (body.email !== undefined) {
    patch.email = email(body.email);
    const existing = getUserByEmail(patch.email);
    if (existing && existing.id !== ctx.user.id) throw fail(409, 'CONFLICT', 'That email is already in use.');
  }

  if (Object.keys(patch).length === 0) {
    throw fail(400, 'VALIDATION_ERROR', 'No updatable fields were provided.');
  }
  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE users SET ${sets}, updated_at = ? WHERE id = ?`)
    .run(...Object.values(patch), Date.now(), ctx.user.id);
  logActivity(ctx.user.id, 'profile', 'Updated profile');
  return { data: { user: publicUser(getUserById(ctx.user.id)) } };
}

function changePassword(ctx) {
  const body = requireObject(ctx.body);
  if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
    throw fail(400, 'VALIDATION_ERROR', 'currentPassword and newPassword are required.');
  }
  if (!verifyPassword(body.currentPassword, ctx.user.password_hash)) {
    throw fail(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
  }
  if (body.newPassword.length < 8 || body.newPassword.length > 128) {
    throw fail(400, 'VALIDATION_ERROR', 'New password must be 8-128 characters.',
      [{ field: 'newPassword', message: 'Password must be 8-128 characters.' }]);
  }
  if (body.newPassword === body.currentPassword) {
    throw fail(400, 'VALIDATION_ERROR', 'New password must differ from the current password.');
  }
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .run(hashPassword(body.newPassword), Date.now(), ctx.user.id);
  revokeAllForUser(ctx.user.id);
  logActivity(ctx.user.id, 'security', 'Password changed; sessions revoked');
  return { data: { changed: true, sessionsRevoked: true } };
}

module.exports = function registerProfileRoutes(router) {
  router.get('/api/profile', { auth: true }, get);
  router.patch('/api/profile', { auth: true }, update);
  router.post('/api/profile/password', { auth: true }, changePassword);
};
