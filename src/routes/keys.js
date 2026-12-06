'use strict';

const { fail, paginate } = require('../responses');
const { requireObject, label } = require('../validators');
const keys = require('../keys');
const db = require('../db');

function list(ctx) {
  const { page, limit, offset } = paginate(ctx.query);
  const result = keys.listKeys(ctx.user.id, {
    status: ctx.query.status,
    type: ctx.query.type,
    search: ctx.query.search,
    page, limit, offset,
  });
  return {
    data: result.items,
    meta: { page, limit, total: result.total, hasMore: result.hasMore,
      status: ctx.query.status || 'all', type: ctx.query.type || 'all' },
  };
}

function generate(ctx) {
  const body = requireObject(ctx.body);
  const keyLabel = label(body.label || 'Untitled key');
  const result = keys.generate({
    userId: ctx.user.id,
    label: keyLabel,
    type: body.type || 'license',
    days: body.days,
    expiresAt: body.expiresAt,
    note: body.note,
    count: body.count,
  });
  if (result.error) throw fail(400, 'VALIDATION_ERROR', result.error);
  return { status: 201, data: { keys: result.keys, count: result.keys.length } };
}

function getOne(ctx) {
  const key = keys.getKey(ctx.user.id, ctx.params.id);
  if (!key) throw fail(404, 'NOT_FOUND', 'Key not found.');
  return { data: key };
}

function update(ctx) {
  const body = requireObject(ctx.body);
  const allowed = ['label', 'note', 'expiresAt', 'days'];
  const patch = {};
  for (const field of allowed) if (body[field] !== undefined) patch[field] = body[field];
  if (patch.label !== undefined) patch.label = label(patch.label);
  if (Object.keys(patch).length === 0) {
    throw fail(400, 'VALIDATION_ERROR', 'No updatable fields were provided.');
  }
  const result = keys.updateKey(ctx.user.id, ctx.params.id, patch);
  if (!result) throw fail(404, 'NOT_FOUND', 'Key not found.');
  if (result.error) throw fail(400, 'VALIDATION_ERROR', result.error);
  return { data: result };
}

function revoke(ctx) {
  const result = keys.revokeKey(ctx.user.id, ctx.params.id);
  if (!result) throw fail(404, 'NOT_FOUND', 'Key not found.');
  return { data: result };
}

function remove(ctx) {
  const result = keys.deleteKey(ctx.user.id, ctx.params.id);
  if (!result) throw fail(404, 'NOT_FOUND', 'Key not found.');
  return { status: 204 };
}

/** Verify a key by its plaintext value (never stored). Useful for integrations. */
function verify(ctx) {
  const body = requireObject(ctx.body);
  if (typeof body.key !== 'string' || !body.key) {
    throw fail(400, 'VALIDATION_ERROR', 'key is required.', [{ field: 'key', message: 'Required.' }]);
  }
  const row = keys.findByPlain(body.key.trim().toUpperCase());
  const now = Date.now();
  if (!row || row.user_id !== ctx.user.id) {
    return { data: { valid: false, reason: 'not_found' } };
  }
  const status = keys.effectiveStatus(row, now);
  return { data: {
    valid: status === 'active',
    reason: status === 'active' ? 'ok' : status,
    key: keys.shapeKey(row, now),
    checkedAt: now,
  } };
}

function summary(ctx) {
  return { data: keys.stats(ctx.user.id) };
}

module.exports = function registerKeyRoutes(router) {
  router.get('/api/keys', { auth: true }, list);
  router.get('/api/keys/summary', { auth: true }, summary);
  router.post('/api/keys/generate', { auth: true }, generate);
  router.post('/api/keys/verify', { auth: true }, verify);
  router.get('/api/keys/:id', { auth: true }, getOne);
  router.patch('/api/keys/:id', { auth: true }, update);
  router.post('/api/keys/:id/revoke', { auth: true }, revoke);
  router.delete('/api/keys/:id', { auth: true }, remove);
};
