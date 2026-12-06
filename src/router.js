'use strict';

const { ok, error, noContent, fail } = require('./responses');
const { auth, loginRateLimit } = require('./middleware');

function templateToRegex(template) {
  const names = [];
  const pattern = template
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        names.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${pattern}/?$`), names };
}

class Router {
  constructor() {
    this.global = [];
    this.routes = [];
  }

  use(fn) {
    this.global.push(fn);
    return this;
  }

  add(method, template, opts, handler) {
    if (typeof opts === 'function') {
      handler = opts;
      opts = {};
    }
    opts = opts || {};
    const { regex, names } = templateToRegex(template);
    this.routes.push({ method, regex, names, opts, handler });
    return this;
  }

  get(t, o, h) { return this.add('GET', t, o, h); }
  post(t, o, h) { return this.add('POST', t, o, h); }
  patch(t, o, h) { return this.add('PATCH', t, o, h); }
  put(t, o, h) { return this.add('PUT', t, o, h); }
  delete(t, o, h) { return this.add('DELETE', t, o, h); }

  match(method, pathname) {
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const m = route.regex.exec(pathname);
      if (!m) continue;
      const params = {};
      route.names.forEach((name, i) => { params[name] = decodeURIComponent(m[i + 1]); });
      return { route, params };
    }
    return null;
  }

  async handle(req, res) {
    try {
      await runGlobal(this.global, req, res);
      if (res.writableEnded || res.headersSent) return;

      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const found = this.match(req.method, url.pathname);
      if (!found) throw fail(404, 'NOT_FOUND', `No ${req.method} route matches ${url.pathname}.`);

      const ctx = {
        req,
        res,
        params: found.params,
        query: Object.fromEntries(url.searchParams.entries()),
        body: req.parsedBody || {},
        user: null,
        token: null,
      };

      if (found.route.opts.rate) loginRateLimit(ctx);
      if (found.route.opts.auth) auth(ctx);

      const result = await Promise.resolve(found.route.handler(ctx));
      if (res.writableEnded || res.headersSent) return;

      if (result === undefined || result === null) return noContent(res);
      if (result.raw) return; // handler wrote its own response
      const status = result.status || found.route.opts.status || 200;
      return ok(res, result.data, status, result.meta);
    } catch (err) {
      return error(res, err);
    }
  }
}

function runGlobal(list, req, res) {
  return new Promise((resolve, reject) => {
    let i = 0;
    function next(err) {
      if (err) return reject(err);
      if (i >= list.length) return resolve();
      const fn = list[i++];
      try {
        const out = fn(req, res, next);
        if (out && typeof out.then === 'function') out.then(() => {}, reject);
      } catch (e) {
        reject(e);
      }
    }
    next();
  });
}

module.exports = Router;
