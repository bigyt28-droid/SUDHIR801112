'use strict';

const { fail } = require('./responses');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validationError(details) {
  throw fail(400, 'VALIDATION_ERROR', 'One or more fields are invalid.', details);
}

function requireObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    validationError([{ field: 'body', message: 'A JSON object is required.' }]);
  }
  return body;
}

function email(value, field = 'email') {
  if (typeof value !== 'string' || !EMAIL_RE.test(value.trim())) {
    validationError([{ field, message: 'Enter a valid email address.' }]);
  }
  return value.trim().toLowerCase();
}

function password(value, field = 'password') {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    validationError([{ field, message: 'Password must be 8-128 characters.' }]);
  }
  return value;
}

function name(value, field = 'name') {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 80) {
    validationError([{ field, message: 'Name must be 1-80 characters.' }]);
  }
  return value.trim();
}

function label(value, field = 'label') {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 120) {
    validationError([{ field, message: 'Label must be 1-120 characters.' }]);
  }
  return value.trim();
}

function pickBoolean(value, field) {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  validationError([{ field, message: 'Must be a boolean.' }]);
}

module.exports = {
  validationError, requireObject, email, password, name, label, pickBoolean, EMAIL_RE,
};
