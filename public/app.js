/* ============================================================
   Nexus Panel — client application
   Handles sessions, token rotation, and all console views.
   ============================================================ */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const STORAGE_KEY = 'nexus_panel_session';
  const VIEWS = new Set(['dashboard', 'keys', 'generate', 'settings', 'profile']);
  const TITLES = {
    dashboard: ['Dashboard', 'Overview of your account and keys'],
    keys: ['Key management', 'Create, inspect, revoke and delete keys'],
    generate: ['Generate keys', 'Mint new keys with scoped validity'],
    settings: ['Settings', 'Preferences and security options'],
    profile: ['Profile', 'Your account details and password'],
  };

  const state = {
    tokens: null,
    user: null,
    settings: null,
    view: 'dashboard',
    keysQuery: { page: 1, status: 'all', type: 'all', search: '' },
    keysMeta: null,
    refreshTimer: null,
    refreshing: false,
    searchTimer: null,
  };

  /* ------------------------------ utilities ------------------------------ */
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  function fmtDate(ms) {
    if (!ms) return 'Never';
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function countdown(ms) {
    if (!ms) return 'Never';
    const delta = ms - Date.now();
    if (delta <= 0) return 'Expired';
    const days = Math.floor(delta / 86400000);
    if (days > 0) return `${days}d ${Math.floor((delta % 86400000) / 3600000)}h`;
    const hours = Math.floor(delta / 3600000);
    const mins = Math.floor((delta % 3600000) / 60000);
    return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
  }

  function timeAgo(ms) {
    const delta = Date.now() - ms;
    if (delta < 60000) return 'just now';
    if (delta < 3600000) return `${Math.floor(delta / 60000)}m ago`;
    if (delta < 86400000) return `${Math.floor(delta / 3600000)}h ago`;
    return `${Math.floor(delta / 86400000)}d ago`;
  }

  function initials(name) {
    return String(name || '?').split(/\s+/).slice(0, 2).map((s) => s[0] || '').join('').toUpperCase();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('success', 'Copied', 'Key copied to clipboard.');
    } catch {
      toast('error', 'Copy failed', 'Select the text and copy manually.', 500);
    }
  }

  function toast(type, title, msg, status) {
    const el = document.createElement('div');
    el.className = `toast toast--${type}`;
    el.innerHTML = `<div class="toast__icon">${type === 'success' ? '✓' : type === 'error' ? '!' : 'i'}</div>
      <div class="toast__body"><div class="toast__title">${esc(title)}${status ? ` <span class="toast__status">HTTP ${status}</span>` : ''}</div>
      <div class="toast__msg">${esc(msg)}</div></div>`;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(6px)'; setTimeout(() => el.remove(), 250); }, 5200);
  }

  function apiError(err) {
    const detail = Array.isArray(err.details) && err.details.length
      ? err.details.map((d) => `${d.field}: ${d.message}`).join(' · ') : '';
    toast('error', `Request failed${err.status ? ` · ${err.status}` : ''}`, detail || err.message, err.status);
  }

  /* ------------------------------ session -------------------------------- */
  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.tokens?.accessToken || !parsed?.tokens?.refreshToken) return null;
      return parsed;
    } catch { return null; }
  }

  function saveSession() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ tokens: state.tokens, user: state.user, settings: state.settings }));
  }

  function clearSession() {
    localStorage.removeItem(STORAGE_KEY);
    state.tokens = null;
    state.user = null;
    state.settings = null;
  }

  async function refreshTokens() {
    if (state.refreshing) return false;
    const rt = state.tokens?.refreshToken;
    if (!rt) return false;
    state.refreshing = true;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: rt }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error?.message || 'refresh failed');
      state.tokens = { ...state.tokens, ...json.data.tokens };
      if (json.data.user) state.user = json.data.user;
      saveSession();
      return true;
    } catch {
      doLogout(false);
      toast('error', 'Session ended', 'Your session expired. Please sign in again.');
      return false;
    } finally {
      state.refreshing = false;
    }
  }

  async function api(path, opts = {}) {
    const method = opts.method || 'GET';
    const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.tokens?.accessToken) headers.Authorization = `Bearer ${state.tokens.accessToken}`;

    let res = await fetch(path, { method, headers, body });
    let json = await res.json().catch(() => null);
    const code = json?.error?.code;
    const canRefresh = res.status === 401 && ['TOKEN_EXPIRED', 'TOKEN_INVALID', 'UNAUTHORIZED'].includes(code)
      && !['/api/auth/refresh', '/api/auth/login'].includes(path) && !!state.tokens?.refreshToken;

    if (canRefresh && await refreshTokens()) {
      headers.Authorization = `Bearer ${state.tokens.accessToken}`;
      res = await fetch(path, { method, headers, body });
      json = await res.json().catch(() => null);
    }

    if (!res.ok) {
      const err = new Error(json?.error?.message || `Request failed (HTTP ${res.status})`);
      err.status = res.status;
      err.code = json?.error?.code;
      err.details = json?.error?.details;
      throw err;
    }
    return { data: json?.data, meta: json?.meta, status: res.status };
  }

  function doLogout(callServer = true) {
    if (callServer && state.tokens?.accessToken) {
      api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    }
    clearSession();
    stopSessionTimer();
    $('#app-shell').hidden = true;
    $('#auth-screen').hidden = false;
    $('#auth-password').value = '';
    $('#auth-error').hidden = true;
    location.hash = '';
  }

  function startSessionTimer() {
    stopSessionTimer();
    state.refreshTimer = setInterval(async () => {
      if (!state.tokens?.expiresAt) return;
      const remaining = state.tokens.expiresAt - Date.now();
      if (remaining <= 30000) {
        await refreshTokens();
      }
      updateSessionPill();
    }, 1000);
    updateSessionPill();
  }

  function stopSessionTimer() {
    if (state.refreshTimer) clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }

  function updateSessionPill() {
    const pill = $('#session-pill');
    const dot = $('#session-dot');
    const text = $('#session-text');
    if (!state.tokens?.expiresAt) { pill.hidden = true; return; }
    pill.hidden = false;
    const rem = state.tokens.expiresAt - Date.now();
    if (rem <= 0) {
      dot.className = 'dot dot--bad';
      text.textContent = 'Token expired — rotating…';
    } else if (rem <= 60000) {
      dot.className = 'dot dot--warn';
      text.textContent = `Refreshing in ${Math.ceil(rem / 1000)}s`;
    } else {
      dot.className = 'dot dot--ok';
      text.textContent = `Access token · ${Math.floor(rem / 60000)}m ${Math.floor((rem % 60000) / 1000)}s left`;
    }
  }

  function applyTheme(theme) {
    const resolved = theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : theme;
    document.documentElement.setAttribute('data-theme', resolved);
  }

  function enterApp(authResult) {
    state.tokens = authResult.tokens;
    state.user = authResult.user;
    saveSession();
    $('#auth-screen').hidden = true;
    $('#app-shell').hidden = false;
    $('#topbar-avatar').textContent = initials(state.user?.name);
    $('#topbar-avatar').title = state.user?.name || '';
    startSessionTimer();
    // Load preferences + fresh identity, but do not block the UI on failure.
    Promise.all([api('/api/settings'), api('/api/auth/me')])
      .then(([s, me]) => {
        state.settings = s.data;
        state.user = me.data.user;
        if (me.data.settings) {
          state.settings = {
            theme: me.data.settings.theme, language: me.data.settings.language,
            notifications: me.data.settings.notifications, twoFactor: me.data.settings.twoFactor,
            sessionTimeout: me.data.settings.sessionTimeout,
          };
        }
        saveSession();
        applyTheme(state.settings?.theme || 'dark');
        updateSessionPill();
      })
      .catch(() => {});
    const hash = location.hash.replace(/^#\/?/, '');
    state.view = VIEWS.has(hash) ? hash : 'dashboard';
    renderView();
  }

  /* ------------------------------ auth UI -------------------------------- */
  let authMode = 'login';

  function setAuthMode(mode) {
    authMode = mode;
    $$('.auth-tab').forEach((t) => t.classList.toggle('is-active', t.dataset.authTab === mode));
    $('#auth-name-field').hidden = mode !== 'register';
    $('#auth-submit').textContent = mode === 'login' ? 'Sign in' : 'Create account';
    $('#auth-error').hidden = true;
  }

  async function submitAuth(event) {
    event.preventDefault();
    const btn = $('#auth-submit');
    const errBox = $('#auth-error');
    errBox.hidden = true;
    btn.disabled = true;
    btn.textContent = authMode === 'login' ? 'Signing in…' : 'Creating account…';

    const payload = {
      email: $('#auth-email').value.trim(),
      password: $('#auth-password').value,
    };
    if (authMode === 'register') payload.name = $('#auth-name').value.trim();

    try {
      const res = await fetch(authMode === 'login' ? '/api/auth/login' : '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        const msg = json?.error?.message || `Request failed (HTTP ${res.status})`;
        const details = Array.isArray(json?.error?.details)
          ? json.error.details.map((d) => d.message).join(' · ') : '';
        errBox.textContent = `${msg}${details ? ` — ${details}` : ''} (HTTP ${res.status})`;
        errBox.hidden = false;
        toast('error', 'Authentication failed', msg, res.status);
        return;
      }
      if (authMode === 'register') toast('success', 'Account created', 'Welcome to Nexus Panel.', 201);
      enterApp(json.data);
    } catch (e) {
      errBox.textContent = e.message || 'Network error';
      errBox.hidden = false;
      toast('error', 'Network error', 'Could not reach the server.');
    } finally {
      btn.disabled = false;
      btn.textContent = authMode === 'login' ? 'Sign in' : 'Create account';
    }
  }

  /* ------------------------------ view shell ----------------------------- */
  const loadingHTML = `<div class="loading"><div><div class="spinner"></div>Loading…</div></div>`;
  const errorHTML = (err) => `<div class="card"><div class="empty"><h3>Could not load this view</h3>
    <p>${esc(err.message)} ${err.status ? `(HTTP ${err.status})` : ''}</p>
    <button class="btn btn-sm" data-action="retry">Try again</button></div></div>`;

  async function renderView() {
    const view = state.view;
    const [title, subtitle] = TITLES[view] || ['Panel', ''];
    $('#page-title').textContent = title;
    $('#page-subtitle').textContent = subtitle;
    $$('.nav-item[data-view]').forEach((a) => a.classList.toggle('is-active', a.dataset.view === view));
    $('#overlay').hidden = true;
    $('#app-shell').classList.remove('nav-open');

    const content = $('#content');
    content.innerHTML = loadingHTML;
    try {
      let html;
      if (view === 'dashboard') html = await renderDashboard();
      else if (view === 'keys') html = await renderKeys();
      else if (view === 'generate') html = renderGenerate();
      else if (view === 'settings') html = await renderSettings();
      else if (view === 'profile') html = await renderProfile();
      content.innerHTML = html || '';
    } catch (err) {
      content.innerHTML = errorHTML(err);
      apiError(err);
    }
  }

  /* ------------------------------ dashboard ------------------------------ */
  async function renderDashboard() {
    const [{ data: dash }, { data: summary }] = await Promise.all([
      api('/api/dashboard'), api('/api/keys/summary'),
    ]);
    const s = dash.stats;
    const cards = [
      ['Total keys', summary.total, 'All keys in your account', '🔑', ''],
      ['Active', summary.active, `${summary.expiringSoon} expiring within 7 days`, '✓', 'is-green'],
      ['Expired', summary.expired, 'No longer valid', '⌛', 'is-amber'],
      ['Revoked', summary.revoked, 'Manually disabled', '⊘', 'is-red'],
    ].map(([label, value, foot, icon, cls]) => `
      <div class="card stat-card ${cls}">
        <div class="stat-icon">${icon}</div>
        <div class="stat-label">${esc(label)}</div>
        <div class="stat-value">${esc(value)}</div>
        <div class="stat-foot">${esc(foot)}</div>
      </div>`).join('');

    const activity = (dash.activity || []).map((a) => `
      <div class="activity-item">
        <div class="activity-icon">${esc(a.type[0] || '•')}</div>
        <div class="activity-body"><strong>${esc(a.message)}</strong>
          <div class="activity-tag">${esc(a.type)}</div></div>
        <div class="activity-time">${esc(timeAgo(a.createdAt))}</div>
      </div>`).join('') || '<p class="card-sub">No activity yet.</p>';

    return `
      <div class="grid grid-stats" style="margin-bottom:18px">${cards}</div>
      <div class="grid grid-2">
        <div class="card">
          <div class="card-head"><h2>Recent activity</h2><button class="btn btn-ghost btn-sm" data-action="goto" data-view="keys">View keys →</button></div>
          <div class="activity-list">${activity}</div>
        </div>
        <div class="card">
          <div class="card-head"><h2>Account & security</h2></div>
          <div class="kv"><span>Signed in as</span><span>${esc(dash.user.email)}</span></div>
          <div class="kv"><span>Account name</span><span>${esc(dash.user.name)}</span></div>
          <div class="kv"><span>Role</span><span>${esc(dash.user.role)}</span></div>
          <div class="kv"><span>Two-factor auth</span><span>${dash.security.twoFactorEnabled ? 'Enabled' : 'Disabled'}</span></div>
          <div class="kv"><span>Session timeout</span><span>${esc(dash.security.sessionTimeoutSeconds)}s</span></div>
          <div class="kv"><span>Server time</span><span>${esc(fmtDate(dash.serverTime))}</span></div>
          <div class="form-actions" style="margin-top:16px">
            <button class="btn btn-sm" data-action="goto" data-view="generate">Generate a key</button>
            <button class="btn btn-ghost btn-sm" data-action="goto" data-view="settings">Security settings</button>
          </div>
        </div>
      </div>`;
  }

  /* ------------------------------ keys ----------------------------------- */
  async function renderKeys() {
    const q = state.keysQuery;
    const params = new URLSearchParams({ page: q.page, limit: 10, status: q.status, type: q.type });
    if (q.search) params.set('search', q.search);
    const { data, meta } = await api(`/api/keys?${params.toString()}`);
    state.keysMeta = meta;

    const statusOpts = ['all', 'active', 'expired', 'revoked'].map((v) =>
      `<option value="${v}" ${q.status === v ? 'selected' : ''}>${v === 'all' ? 'All statuses' : v}</option>`).join('');
    const typeOpts = ['all', 'license', 'api', 'trial'].map((v) =>
      `<option value="${v}" ${q.type === v ? 'selected' : ''}>${v === 'all' ? 'All types' : v}</option>`).join('');

    const rows = (data || []).map((k) => `
      <tr>
        <td><strong>${esc(k.label)}</strong><div class="card-sub">${esc(k.id.slice(0, 8))}</div></td>
        <td><span class="badge badge--neutral">${esc(k.type)}</span></td>
        <td><span class="key-display">${esc(k.display)}</span></td>
        <td><span class="badge badge--${esc(k.status)}">${esc(k.status)}</span></td>
        <td>${esc(k.expiresAt ? fmtDate(k.expiresAt) : 'Never')}<div class="card-sub">${esc(countdown(k.expiresAt))}</div></td>
        <td>
          <div class="row-actions">
            <button class="icon-btn" data-action="key-view" data-id="${esc(k.id)}" title="Details">ⓘ</button>
            <button class="icon-btn" data-action="key-copy" data-display="${esc(k.display)}" title="Copy masked key">⧉</button>
            <button class="icon-btn" data-action="key-revoke" data-id="${esc(k.id)}" title="Revoke" ${k.status === 'revoked' ? 'disabled' : ''}>⊘</button>
            <button class="icon-btn is-danger" data-action="key-delete" data-id="${esc(k.id)}" title="Delete">✕</button>
          </div>
        </td>
      </tr>`).join('');

    const table = rows ? `
      <div class="table-wrap"><table>
        <thead><tr><th>Label</th><th>Type</th><th>Key</th><th>Status</th><th>Expiry</th><th>Actions</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : `
      <div class="empty"><h3>No keys found</h3><p>Adjust your filters or generate a new key.</p>
        <button class="btn btn-sm" data-action="goto" data-view="generate">Generate keys</button></div>`;

    const total = meta?.total || 0;
    const page = meta?.page || 1;
    return `
      <div class="card">
        <div class="card-head">
          <div><h2>Your keys</h2><p class="card-sub">${total} total · showing page ${page}</p></div>
          <button class="btn btn-primary btn-sm" data-action="goto" data-view="generate">+ Generate</button>
        </div>
        <div class="toolbar">
          <div class="field"><input id="key-search" type="search" placeholder="Search label or key…" value="${esc(q.search)}" /></div>
          <div class="field"><select id="key-status">${statusOpts}</select></div>
          <div class="field"><select id="key-type">${typeOpts}</select></div>
        </div>
        ${table}
        <div class="pagination">
          <span>Page ${page} of ${Math.max(1, Math.ceil(total / (meta?.limit || 10)))}</span>
          <div class="row-actions">
            <button class="btn btn-sm" data-action="key-page" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>← Previous</button>
            <button class="btn btn-sm" data-action="key-page" data-page="${page + 1}" ${meta?.hasMore ? '' : 'disabled'}>Next →</button>
          </div>
        </div>
      </div>`;
  }

  /* ------------------------------ generate ------------------------------- */
  function renderGenerate() {
    return `
      <div class="grid grid-2">
        <div class="card">
          <div class="card-head"><h2>Generate new keys</h2></div>
          <form id="generate-form" class="form-grid" novalidate>
            <div class="field">
              <label for="gen-label">Label</label>
              <input id="gen-label" name="label" type="text" placeholder="e.g. Mobile app rollout" required />
            </div>
            <div class="form-row">
              <div class="field">
                <label for="gen-type">Key type</label>
                <select id="gen-type" name="type">
                  <option value="license">License</option>
                  <option value="api">API</option>
                  <option value="trial">Trial</option>
                </select>
              </div>
              <div class="field">
                <label for="gen-count">Quantity (1-50)</label>
                <input id="gen-count" name="count" type="number" min="1" max="50" value="1" />
              </div>
            </div>
            <div class="field">
              <label for="gen-days">Validity (days)</label>
              <input id="gen-days" name="days" type="number" min="1" max="3650" value="30" />
              <div class="hint">Leave blank for a key that never expires.</div>
            </div>
            <div class="field">
              <label for="gen-note">Note (optional)</label>
              <textarea id="gen-note" name="note" rows="2" placeholder="Internal note…"></textarea>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-primary">Generate keys</button>
              <button type="reset" class="btn btn-ghost">Reset</button>
            </div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><h2>Output</h2><span class="card-sub">Plaintext is shown once</span></div>
          <div id="generate-result"><p class="card-sub">Generated keys will appear here. Copy them before leaving this page — only a hash is stored.</p></div>
        </div>
      </div>`;
  }

  async function submitGenerate(event) {
    event.preventDefault();
    const form = event.target;
    const btn = $('button[type="submit"]', form);
    const payload = {
      label: $('#gen-label').value.trim(),
      type: $('#gen-type').value,
      count: Number($('#gen-count').value),
      days: $('#gen-days').value === '' ? null : Number($('#gen-days').value),
      note: $('#gen-note').value.trim() || undefined,
    };
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const { data } = await api('/api/keys/generate', { method: 'POST', body: payload });
      const keys = data.keys || [];
      $('#generate-result').innerHTML = `
        <div class="result-box">
          <strong>${keys.length} key${keys.length === 1 ? '' : 's'} generated</strong>
          <div class="card-sub">Type: ${esc(keys[0]?.type)} · Expires: ${esc(keys[0]?.expiresAt ? fmtDate(keys[0].expiresAt) : 'Never')}</div>
          ${keys.map((k) => `<div class="generated-key"><span>${esc(k.plain)}</span>
            <button class="icon-btn" data-action="copy-plain" data-key="${esc(k.plain)}" title="Copy">⧉</button></div>`).join('')}
          <div class="form-actions" style="margin-top:14px">
            <button class="btn btn-sm" data-action="copy-all" data-keys="${esc(keys.map((k) => k.plain).join('\n'))}">Copy all</button>
            <button class="btn btn-ghost btn-sm" data-action="goto" data-view="keys">Go to keys</button>
          </div>
        </div>`;
      toast('success', 'Keys generated', `${keys.length} new key(s) created.`, 201);
    } catch (err) {
      apiError(err);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate keys';
    }
  }

  /* ------------------------------ settings ------------------------------- */
  async function renderSettings() {
    const { data: s } = await api('/api/settings');
    const themeOpts = ['dark', 'light', 'system'].map((v) =>
      `<option value="${v}" ${s.theme === v ? 'selected' : ''}>${v}</option>`).join('');
    const langOpts = ['en', 'es', 'fr', 'de', 'hi'].map((v) =>
      `<option value="${v}" ${s.language === v ? 'selected' : ''}>${v.toUpperCase()}</option>`).join('');
    return `
      <div class="grid grid-2">
        <div class="card">
          <div class="card-head"><h2>Preferences</h2></div>
          <form id="settings-form" class="form-grid">
            <div class="form-row">
              <div class="field"><label for="set-theme">Theme</label><select id="set-theme" name="theme">${themeOpts}</select></div>
              <div class="field"><label for="set-lang">Language</label><select id="set-lang" name="language">${langOpts}</select></div>
            </div>
            <div class="field">
              <label for="set-timeout">Session timeout (seconds: 300-86400)</label>
              <input id="set-timeout" name="sessionTimeout" type="number" min="300" max="86400" value="${esc(s.sessionTimeout)}" />
            </div>
            <div class="check-row"><div><strong>Notifications</strong><p>Receive in-app activity notifications.</p></div>
              <label class="switch"><input type="checkbox" name="notifications" ${s.notifications ? 'checked' : ''}/><span></span></label></div>
            <div class="form-actions"><button type="submit" class="btn btn-primary">Save preferences</button></div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><h2>Security</h2></div>
          <div class="check-row"><div><strong>Two-factor authentication</strong><p>Require a second factor at sign-in.</p></div>
            <label class="switch"><input type="checkbox" id="set-2fa" ${s.twoFactor ? 'checked' : ''}/><span></span></label></div>
          <div class="divider"></div>
          <div class="kv"><span>Last updated</span><span>${esc(fmtDate(s.updatedAt))}</span></div>
          <div class="kv"><span>Access token lifetime</span><span>15 minutes (rotating)</span></div>
          <div class="kv"><span>Refresh token lifetime</span><span>7 days (rotating)</span></div>
          <div class="form-actions" style="margin-top:16px">
            <button class="btn btn-sm" id="save-2fa">Save security settings</button>
            <button class="btn btn-ghost btn-sm" data-action="goto" data-view="profile">Change password</button>
          </div>
        </div>
      </div>`;
  }

  async function submitSettings(event) {
    event.preventDefault();
    const form = event.target;
    const btn = $('button[type="submit"]', form);
    const payload = {
      theme: $('#set-theme').value,
      language: $('#set-lang').value,
      sessionTimeout: Number($('#set-timeout').value),
      notifications: $('input[name="notifications"]', form).checked,
    };
    btn.disabled = true;
    try {
      const { data } = await api('/api/settings', { method: 'PATCH', body: payload });
      state.settings = data;
      saveSession();
      applyTheme(data.theme);
      toast('success', 'Settings saved', 'Your preferences were updated.');
    } catch (err) { apiError(err); }
    finally { btn.disabled = false; }
  }

  async function saveTwoFactor() {
    try {
      const { data } = await api('/api/settings', { method: 'PATCH', body: { twoFactor: $('#set-2fa').checked } });
      state.settings = data;
      toast('success', 'Security updated', `Two-factor authentication ${data.twoFactor ? 'enabled' : 'disabled'}.`);
    } catch (err) { apiError(err); }
  }

  /* ------------------------------ profile -------------------------------- */
  async function renderProfile() {
    const { data } = await api('/api/profile');
    const u = data.user;
    return `
      <div class="grid grid-2">
        <div class="card">
          <div class="card-head"><h2>Account details</h2></div>
          <form id="profile-form" class="form-grid" novalidate>
            <div class="field"><label for="prof-name">Display name</label>
              <input id="prof-name" name="name" type="text" value="${esc(u.name)}" required /></div>
            <div class="field"><label for="prof-email">Email address</label>
              <input id="prof-email" name="email" type="email" value="${esc(u.email)}" required /></div>
            <div class="kv"><span>User ID</span><span>${esc(u.id)}</span></div>
            <div class="kv"><span>Member since</span><span>${esc(fmtDate(u.createdAt))}</span></div>
            <div class="kv"><span>Role</span><span>${esc(u.role)}</span></div>
            <div class="form-actions"><button type="submit" class="btn btn-primary">Save changes</button></div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><h2>Change password</h2></div>
          <form id="password-form" class="form-grid" novalidate>
            <div class="field"><label for="pwd-current">Current password</label>
              <input id="pwd-current" name="currentPassword" type="password" autocomplete="current-password" required /></div>
            <div class="field"><label for="pwd-new">New password</label>
              <input id="pwd-new" name="newPassword" type="password" autocomplete="new-password" required />
              <div class="hint">8-128 characters. All sessions will be signed out.</div></div>
            <div class="form-actions"><button type="submit" class="btn btn-danger">Update password</button></div>
          </form>
        </div>
      </div>`;
  }

  async function submitProfile(event) {
    event.preventDefault();
    const btn = $('button[type="submit"]', event.target);
    btn.disabled = true;
    try {
      const { data } = await api('/api/profile', {
        method: 'PATCH',
        body: { name: $('#prof-name').value.trim(), email: $('#prof-email').value.trim() },
      });
      state.user = data.user;
      saveSession();
      $('#topbar-avatar').textContent = initials(state.user.name);
      toast('success', 'Profile updated', 'Your details have been saved.');
    } catch (err) { apiError(err); }
    finally { btn.disabled = false; }
  }

  async function submitPassword(event) {
    event.preventDefault();
    const btn = $('button[type="submit"]', event.target);
    btn.disabled = true;
    try {
      const { data } = await api('/api/profile/password', {
        method: 'POST',
        body: { currentPassword: $('#pwd-current').value, newPassword: $('#pwd-new').value },
      });
      toast('success', 'Password changed', 'Please sign in again with your new password.');
      event.target.reset();
      setTimeout(() => doLogout(false), 700);
    } catch (err) { apiError(err); }
    finally { btn.disabled = false; }
  }

  /* ------------------------------ key actions ---------------------------- */
  async function showKeyDetails(id) {
    try {
      const { data: k } = await api(`/api/keys/${encodeURIComponent(id)}`);
      $('#overlay').hidden = false;
      const box = document.createElement('div');
      box.className = 'card';
      box.id = 'key-detail-modal';
      box.style.cssText = 'position:fixed;z-index:50;left:50%;top:50%;transform:translate(-50%,-50%);width:min(460px,calc(100vw - 32px));box-shadow:var(--shadow)';
      box.innerHTML = `
        <div class="card-head"><h2>Key details</h2>
          <button class="icon-btn" data-action="close-modal" title="Close">✕</button></div>
        <div class="kv"><span>Label</span><span>${esc(k.label)}</span></div>
        <div class="kv"><span>Type</span><span>${esc(k.type)}</span></div>
        <div class="kv"><span>Display</span><span class="key-display">${esc(k.display)}</span></div>
        <div class="kv"><span>Status</span><span class="badge badge--${esc(k.status)}">${esc(k.status)}</span></div>
        <div class="kv"><span>Created</span><span>${esc(fmtDate(k.createdAt))}</span></div>
        <div class="kv"><span>Expires</span><span>${esc(k.expiresAt ? fmtDate(k.expiresAt) : 'Never')}</span></div>
        <div class="kv"><span>Days remaining</span><span>${esc(k.daysRemaining ?? '∞')}</span></div>
        <div class="kv"><span>Last used</span><span>${esc(k.lastUsedAt ? fmtDate(k.lastUsedAt) : 'Never')}</span></div>
        <div class="kv"><span>Note</span><span>${esc(k.note || '—')}</span></div>`;
      document.body.appendChild(box);
    } catch (err) { apiError(err); }
  }

  function closeModal() {
    $('#key-detail-modal')?.remove();
    $('#overlay').hidden = true;
  }

  async function keyAction(action, id) {
    try {
      if (action === 'key-revoke') {
        await api(`/api/keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
        toast('success', 'Key revoked', 'The key can no longer be used.');
      } else if (action === 'key-delete') {
        if (!confirm('Delete this key permanently? This cannot be undone.')) return;
        await api(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('success', 'Key deleted', 'The key was removed.');
      }
      renderView();
    } catch (err) { apiError(err); }
  }

  /* ------------------------------ delegates ------------------------------ */
  function bindEvents() {
    $$('.auth-tab').forEach((tab) => tab.addEventListener('click', () => setAuthMode(tab.dataset.authTab)));
    $('#auth-form').addEventListener('submit', submitAuth);
    $('#toggle-password').addEventListener('click', () => {
      const input = $('#auth-password');
      input.type = input.type === 'password' ? 'text' : 'password';
    });
    $('#logout-btn').addEventListener('click', () => doLogout(true));
    $('#refresh-btn').addEventListener('click', async () => {
      if (await refreshTokens()) toast('success', 'Token refreshed', 'New access token issued.');
    });
    $('#menu-btn').addEventListener('click', () => {
      $('#app-shell').classList.toggle('nav-open');
      $('#overlay').hidden = !$('#app-shell').classList.contains('nav-open');
    });
    $('#overlay').addEventListener('click', () => {
      closeModal();
      $('#app-shell').classList.remove('nav-open');
      $('#overlay').hidden = true;
    });
    window.addEventListener('hashchange', () => {
      if (!state.tokens) return;
      const hash = location.hash.replace(/^#\/?/, '');
      state.view = VIEWS.has(hash) ? hash : 'dashboard';
      renderView();
    });

    const content = $('#content');
    content.addEventListener('submit', (e) => {
      if (e.target.id === 'generate-form') submitGenerate(e);
      else if (e.target.id === 'settings-form') submitSettings(e);
      else if (e.target.id === 'profile-form') submitProfile(e);
      else if (e.target.id === 'password-form') submitPassword(e);
    });
    content.addEventListener('input', (e) => {
      if (e.target.id === 'key-search') {
        clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(() => {
          state.keysQuery.search = e.target.value.trim();
          state.keysQuery.page = 1;
          renderView();
        }, 350);
      }
    });
    content.addEventListener('change', (e) => {
      if (e.target.id === 'key-status') { state.keysQuery.status = e.target.value; state.keysQuery.page = 1; renderView(); }
      if (e.target.id === 'key-type') { state.keysQuery.type = e.target.value; state.keysQuery.page = 1; renderView(); }
    });
    content.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'goto') { location.hash = `#/${btn.dataset.view}`; return; }
      if (action === 'retry') { renderView(); return; }
      if (action === 'key-page') { state.keysQuery.page = Math.max(1, Number(btn.dataset.page)); renderView(); return; }
      if (action === 'key-view') { showKeyDetails(btn.dataset.id); return; }
      if (action === 'key-revoke' || action === 'key-delete') { keyAction(action, btn.dataset.id); return; }
      if (action === 'key-copy') { copyText(btn.dataset.display); return; }
      if (action === 'copy-plain') { copyText(btn.dataset.key); return; }
      if (action === 'copy-all') { copyText(btn.dataset.keys); return; }
      if (action === 'close-modal') { closeModal(); return; }
    });
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="save-2fa"]')) saveTwoFactor();
    });
  }

  /* ------------------------------ boot ----------------------------------- */
  async function boot() {
    bindEvents();
    const saved = loadSession();
    if (!saved) { setAuthMode('login'); return; }
    state.tokens = saved.tokens;
    state.user = saved.user;
    state.settings = saved.settings;
    if (state.settings?.theme) applyTheme(state.settings.theme);
    $('#auth-screen').hidden = true;
    $('#app-shell').hidden = false;
    $('#topbar-avatar').textContent = initials(state.user?.name);
    startSessionTimer();
    const hash = location.hash.replace(/^#\/?/, '');
    state.view = VIEWS.has(hash) ? hash : 'dashboard';
    renderView();
    // Silently validate the session and refresh identity/settings.
    try {
      const { data } = await api('/api/auth/me');
      state.user = data.user;
      if (data.settings) {
        state.settings = {
          theme: data.settings.theme, language: data.settings.language,
          notifications: data.settings.notifications, twoFactor: data.settings.twoFactor,
          sessionTimeout: data.settings.sessionTimeout,
        };
        applyTheme(state.settings.theme);
      }
      saveSession();
    } catch { /* api() already attempted a refresh */ }
  }

  boot();
})();
