'use strict';

/**
 * Consistent response envelopes used across the whole API.
 *
 * Success: { ok: true, data, meta? }
 * Failure: { ok: false, error: { code, message, details? }, meta? }
 */

const ERROR_MESSAGES = {
  BAD_REQUEST: 'The request could not be understood.',
  VALIDATION_ERROR: 'One or more fields are invalid.',
  UNAUTHORIZED: 'Authentication is required.',
  TOKEN_EXPIRED: 'The access token has expired.',
  TOKEN_INVALID: 'The access token is invalid.',
  REFRESH_EXPIRED: 'The session has expired. Please sign in again.',
  REFRESH_INVALID: 'The refresh token is invalid or has been revoked.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  NOT_FOUND: 'The requested resource was not found.',
  CONFLICT: 'The resource already exists.',
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  TOO_MANY_REQUESTS: 'Too many attempts. Please try again later.',
  PAYLOAD_TOO_LARGE: 'The request payload is too large.',
  INTERNAL_ERROR: 'An unexpected error occurred.',
};

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message || ERROR_MESSAGES[code] || 'Request failed');
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = true;
  }
}

function fail(status, code, message, details) {
  return new AppError(status, code, message, details);
}

function ok(res, data, status = 200, meta) {
  const body = { ok: true, data: data === undefined ? null : data };
  if (meta !== undefined) body.meta = meta;
  return send(res, status, body);
}

function error(res, err) {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = ERROR_MESSAGES.INTERNAL_ERROR;
  let details;
  let meta;

  if (err instanceof AppError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
    meta = err.meta;
  } else if (err && err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
    status = 409;
    code = 'CONFLICT';
    message = 'A record with that value already exists.';
  }

  if (status >= 500) {
    // Avoid leaking internal error details to clients.
    console.error('[error]', err && err.stack ? err.stack : err);
    details = undefined;
  }

  const body = { ok: false, error: { code, message } };
  if (details !== undefined) body.error.details = details;
  if (meta !== undefined) body.meta = meta;
  return send(res, status, body);
}

function send(res, status, body) {
  if (res.writableEnded || res.headersSent) return res;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  res.end(payload);
  return res;
}

function noContent(res) {
  if (res.writableEnded || res.headersSent) return res;
  res.statusCode = 204;
  res.end();
  return res;
}

function paginate(query, defaultLimit = 20, maxLimit = 100) {
  const pageRaw = Number.parseInt(query.page, 10);
  const limitRaw = Number.parseInt(query.limit, 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.min(limitRaw, maxLimit)
    : defaultLimit;
  return { page, limit, offset: (page - 1) * limit };
}

module.exports = { AppError, fail, ok, error, send, noContent, paginate, ERROR_MESSAGES };
