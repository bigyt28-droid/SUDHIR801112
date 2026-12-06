# Nexus Panel

A self-contained account console: secure login, dashboard, key management, key generation, settings and profile management. Zero third-party dependencies — uses only Node.js built-ins (`node:http`, `node:sqlite`, `node:crypto`).

## Run

```bash
cd webpanel
node server.js            # or: pnpm start
# open http://localhost:3100
```

Requires Node >= 22.5 for the built-in `node:sqlite` module (verified on Node 26).

Demo account (seeded on first run):

```
admin@example.com  /  Admin123!
```

Configuration via environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3100` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `JWT_SECRET` | dev placeholder | HMAC signing key for access tokens — **set this in production** |
| `ACCESS_TTL` | `900` | Access token lifetime (seconds) |
| `REFRESH_TTL` | `604800` | Refresh token lifetime (seconds) |
| `DB_PATH` | `data/panel.db` | SQLite database file |
| `LOGIN_MAX_ATTEMPTS` | `10` | Failed/sign-in attempts per IP per window |
| `LOGIN_WINDOW_MS` | `900000` | Rate-limit window |
| `SEED_DEMO_USER` | `true` | Seed the demo admin account |
| `TRUST_PROXY` | `false` | Honor `X-Forwarded-For` for rate limiting |

## Response contract

Every endpoint returns JSON with a consistent envelope.

Success:
```json
{ "ok": true, "data": { }, "meta": { } }
```
Failure:
```json
{ "ok": false, "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [ ] } }
```

`204 No Content` responses have no body (logout, delete).

### Status code map

| Code | Meaning |
|---|---|
| `200` | Read/update succeeded |
| `201` | Resource created (register, generate keys) |
| `204` | Success, no body (logout, delete key) |
| `400` | `BAD_REQUEST` (malformed JSON) or `VALIDATION_ERROR` (bad fields, with `details`) |
| `401` | `INVALID_CREDENTIALS`, `UNAUTHORIZED`, `TOKEN_EXPIRED`, `TOKEN_INVALID`, `REFRESH_INVALID`/`REFRESH_EXPIRED` |
| `403` | `FORBIDDEN` (path escape on static serving) |
| `404` | `NOT_FOUND` (unknown route/resource) |
| `409` | `CONFLICT` (duplicate email or unique field) |
| `413` | `PAYLOAD_TOO_LARGE` (request body over 256 KiB) |
| `429` | `TOO_MANY_REQUESTS` (login rate limit, includes `retryAfterMs`) |
| `500` | `INTERNAL_ERROR` (details never exposed to client) |

## API reference

Auth
- `POST /api/auth/register` — `{ name?, email, password }` → `201 { user, tokens }`
- `POST /api/auth/login` — `{ email, password }` → `200 { user, tokens }`
- `POST /api/auth/refresh` — `{ refreshToken }` → `200 { user, tokens }` (rotates refresh token; old token is invalidated)
- `POST /api/auth/logout` — *auth* → `204` (revokes all refresh tokens for the user)
- `GET  /api/auth/me` — *auth* → current user, settings and token issuance/expiry timestamps
- `GET  /api/health` — liveness probe

Dashboard
- `GET /api/dashboard` — *auth* → key statistics, security flags, recent activity, server time

Keys
- `GET    /api/keys?status=&type=&search=&page=&limit=` — *auth* → paginated list (`meta.total`, `meta.hasMore`)
- `GET    /api/keys/summary` — *auth* → `{ total, active, expired, revoked, expiringSoon }`
- `POST   /api/keys/generate` — *auth* → `{ keys:[...], count }` (plaintext returned once)
  - body: `{ label, type: license|api|trial, days?, expiresAt?, count? (1-50), note? }`
- `POST   /api/keys/verify` — *auth* → `{ valid, reason, key, checkedAt }`
- `GET    /api/keys/:id` — *auth* → single key
- `PATCH  /api/keys/:id` — *auth* → update `label`, `note`, `expiresAt`/`days`
- `POST   /api/keys/:id/revoke` — *auth* → revoke a key
- `DELETE /api/keys/:id` — *auth* → `204`

Profile
- `GET  /api/profile` — *auth*
- `PATCH /api/profile` — *auth* → `{ name?, email? }`
- `POST /api/profile/password` — *auth* → `{ currentPassword, newPassword }`; revokes all sessions

Settings
- `GET  /api/settings` — *auth*
- `PATCH /api/settings` — *auth* → `theme` (dark|light|system), `language`, `notifications`, `twoFactor`, `sessionTimeout`

## Token handling & expiry

- Access tokens are HS256 JWTs carrying `{ sub, iat, exp, type: "access" }`, short-lived (15 min default). The API distinguishes **expired** from **invalid** tokens (`TOKEN_EXPIRED` vs `TOKEN_INVALID`) so the client can react correctly.
- Refresh tokens are opaque random values; only their SHA-256 hash is stored. They live for 7 days and **rotate on every use** — a reused token is rejected.
- `tokens` responses expose `expiresIn`, `expiresAt`, `refreshExpiresIn`, `refreshExpiresAt`. The SPA shows a live countdown and refreshes automatically 30 seconds before expiry; on a 401 it transparently refreshes once and retries.
- Changing the password revokes all refresh tokens.
- Passwords are hashed with scrypt (N=2¹⁴, r=8, p=1) using a per-user random salt and compared in constant time.
- Keys are stored as SHA-256 hashes with a masked display string; the plaintext is never persisted and is returned only at generation time.

## Tests

```bash
# with the server running on 3100
PORT=3100 node scripts/smoke-test.js   # 35 end-to-end API checks
node scripts/edge-test.js              # token expiry + rate-limit checks (own server/db)

# reset the database and reseed the demo user
node scripts/reset-db.js
```

## Notes

- Change `JWT_SECRET` before exposing this beyond localhost.
- The demo user is for local evaluation; set `SEED_DEMO_USER=false` in production.
- The in-memory login rate limiter is per-process; for multi-instance deployments use a shared store.
