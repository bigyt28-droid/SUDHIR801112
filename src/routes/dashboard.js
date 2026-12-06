'use strict';

const { publicUser, listActivity, getSettings } = require('../db');
const keys = require('../keys');

module.exports = function registerDashboardRoutes(router) {
  router.get('/api/dashboard', { auth: true }, (ctx) => {
    const now = Date.now();
    const stats = keys.stats(ctx.user.id);
    const settings = getSettings(ctx.user.id);
    return { data: {
      greeting: `Welcome back, ${ctx.user.name.split(' ')[0]}`,
      user: publicUser(ctx.user),
      stats: {
        totalKeys: stats.total,
        activeKeys: stats.active,
        expiredKeys: stats.expired,
        revokedKeys: stats.revoked,
        expiringSoon: stats.expiringSoon,
      },
      security: {
        twoFactorEnabled: Boolean(settings && settings.two_factor),
        sessionTimeoutSeconds: settings ? settings.session_timeout : 900,
      },
      activity: listActivity(ctx.user.id, 8),
      serverTime: now,
    } };
  });
};
