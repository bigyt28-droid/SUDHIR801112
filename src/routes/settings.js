'use strict';

const { fail } = require('../responses');
const { requireObject, pickBoolean } = require('../validators');
const { db, getSettings } = require('../db');

const THEMES = new Set(['dark', 'light', 'system']);
const LANGUAGES = new Set(['en', 'es', 'fr', 'de', 'hi']);

function shape(s) {
  return {
    theme: s.theme,
    language: s.language,
    notifications: Boolean(s.notifications),
    twoFactor: Boolean(s.two_factor),
    sessionTimeout: s.session_timeout,
    updatedAt: s.updated_at,
  };
}

function get(ctx) {
  return { data: shape(getSettings(ctx.user.id)) };
}

function update(ctx) {
  const body = requireObject(ctx.body);
  const patch = {};

  if (body.theme !== undefined) {
    if (!THEMES.has(body.theme)) throw fail(400, 'VALIDATION_ERROR', 'Invalid theme.',
      [{ field: 'theme', message: `Must be one of: ${[...THEMES].join(', ')}.` }]);
    patch.theme = body.theme;
  }
  if (body.language !== undefined) {
    if (!LANGUAGES.has(body.language)) throw fail(400, 'VALIDATION_ERROR', 'Invalid language.',
      [{ field: 'language', message: `Must be one of: ${[...LANGUAGES].join(', ')}.` }]);
    patch.language = body.language;
  }
  const notifications = pickBoolean(body.notifications, 'notifications');
  if (notifications !== undefined) patch.notifications = notifications ? 1 : 0;
  const twoFactor = pickBoolean(body.twoFactor, 'twoFactor');
  if (twoFactor !== undefined) patch.two_factor = twoFactor ? 1 : 0;

  if (body.sessionTimeout !== undefined) {
    const t = Number(body.sessionTimeout);
    if (!Number.isInteger(t) || t < 300 || t > 86400) {
      throw fail(400, 'VALIDATION_ERROR', 'sessionTimeout must be between 300 and 86400 seconds.');
    }
    patch.session_timeout = t;
  }

  if (Object.keys(patch).length === 0) {
    throw fail(400, 'VALIDATION_ERROR', 'No updatable settings were provided.');
  }
  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
  const now = Date.now();
  db.prepare(`UPDATE settings SET ${sets}, updated_at = ? WHERE user_id = ?`)
    .run(...Object.values(patch), now, ctx.user.id);

  const fresh = getSettings(ctx.user.id);
  require('../db').logActivity(ctx.user.id, 'settings', 'Updated preferences', now);
  return { data: shape(fresh) };
}

module.exports = function registerSettingsRoutes(router) {
  router.get('/api/settings', { auth: true }, get);
  router.patch('/api/settings', { auth: true }, update);
};
