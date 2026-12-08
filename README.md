# DataFlow Pro: production backend + app

Your prototype UI, now backed by a real server and database. No npm dependencies: it runs on **Node.js 22.5+** only (built-in `node:sqlite`, `fetch`, `crypto`, `http`).

## Quick start

**Docker (recommended)**
```bash
cp .env.example .env
# edit .env: set APP_SECRET (openssl rand -base64 48), BASE_URL, and whichever integrations you want
docker compose up -d --build
# open http://localhost:3000  (put nginx/Caddy with HTTPS in front for real use)
```

**Without Docker**
```bash
node -v                      # must be >= 22.5
cp .env.example .env         # then: set -a; . ./.env; set +a   (or export the variables you need)
NODE_ENV=development node server/index.js     # dev mode: no APP_SECRET needed, secure cookies off
```
Data lives in `DATA_DIR` (`./data` by default, `/data` in Docker): `dataflow.db` (SQLite, WAL) and `backups/`. Mount it on a persistent disk.

## Environment variables
See `.env.example` (every variable is documented there). Only `APP_SECRET` and `BASE_URL` are required in production; each integration switches on when its variables are set, and the UI shows honestly what is not configured.

| Feature | Variables | Without them |
|---|---|---|
| Core | `APP_SECRET`, `BASE_URL`, `DATA_DIR`, `PORT`, `TRUST_PROXY`, `COOKIE_SECURE`, `SIGNUP_ENABLED` | server refuses to start in production without a 32+ char secret |
| Email | `SMTP_URL`, `MAIL_FROM`, `REQUIRE_EMAIL_VERIFICATION` | no verification/reset/notification emails. Invite links are shown in the UI to copy. Signup does not require verification |
| Google Sheets | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the Integrations tab says Google is not configured |
| AI cleaner | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | rule-based cleaner still works; AI step is off (API returns 503 `ai_not_configured` if explicitly requested) |
| Cloud backup | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PREFIX`, `S3_FORCE_PATH_STYLE` | backups stay on the server volume |
| Backups | `BACKUP_TIME`, `BACKUP_KEEP_DAYS`, `SNAPSHOT_KEEP`, `BACKUP_ENABLED` | defaults: daily 02:30, 14 days |

## Setting up integrations
**Google Sheets**: Google Cloud Console → create a project → enable *Google Sheets API* → OAuth consent screen → Credentials → *OAuth client ID (Web application)*. Add the authorized redirect URI `BASE_URL/api/integrations/google/callback`. Put the client id/secret in `.env`. In the app: Settings → Integrations → Connect Google → create or link a spreadsheet → Push / Pull / Auto-sync. Refresh tokens are stored AES-256-GCM encrypted.

**Slack**: create a Slack app → Incoming Webhooks → add to a channel → paste the URL in Settings → Integrations. A real test message is sent when you connect; the URL must start with `https://hooks.slack.com/`.

**Webhooks**: Settings → Integrations → Webhooks. Each delivery is a JSON POST with headers `X-DataFlow-Event`, `X-DataFlow-Delivery`, `X-DataFlow-Timestamp`, `X-DataFlow-Signature`. Verify it:
```js
const sig = 'v1=' + crypto.createHmac('sha256', SECRET).update(timestamp + '.' + rawBody).digest('hex');
// compare with crypto.timingSafeEqual, and reject timestamps older than 5 minutes
```
Failed deliveries retry with backoff (30s, 2m, 10m, 1h, 6h); there is a delivery log with manual retry. Private/internal destinations are blocked (SSRF protection).

**AI cleaner**: set `ANTHROPIC_API_KEY`. Record values for flagged/candidate records are sent to the Anthropic API when you press *Run analysis with AI*. Output is validated server-side (known record ids, allowed fields, same validators as manual edits). Every apply takes a snapshot first and can be undone.

## Roles
| | viewer | reviewer | editor | admin | owner |
|---|:-:|:-:|:-:|:-:|:-:|
| Read records, activity | ✓ | ✓ | ✓ | ✓ | ✓ |
| Change status | | ✓ | ✓ | ✓ | ✓ |
| Create/edit/delete records, import, export, cleaner | | | ✓ | ✓ | ✓ |
| Automations, integrations, team & invites, backups, settings | | | | ✓ | ✓ |
| Delete forever, empty trash, DB backup, grant admin, transfer ownership | | | | | ✓ |

Enforced on the server for every route (`server/perm.js`); the UI only hides what you cannot use.

## Database schema
`server/schema.sql` (applied by versioned migrations using `PRAGMA user_version`). Tables: `users`, `sessions`, `tokens`, `workspaces`, `members`, `invites`, `records` (soft delete, optimistic `version`), `record_history`, `activity`, `imports`, `integrations`, `oauth_states`, `webhooks`, `webhook_deliveries`, `automations`, `automation_runs`, `jobs`, `cleaner_runs`, `snapshots`, `backups`, `outbox`.

## Architecture
```
server/index.js        HTTP server, routing, CSRF/Origin/rate-limit, error mapping
server/auth.js         signup/login/reset/verify, sessions, TOTP 2FA
server/records.js      records API, import/export, trash, stats, history
server/team.js         members, invites, workspace settings, SSE, activity
server/integrations.js webhooks, Slack, Google Sheets
server/cleaner.js      rules + fuzzy + Claude, apply/undo
server/automations.js  triggers, actions, scheduler, loop guard
server/backup.js       snapshots/restore, DB backups, S3 (SigV4), scheduler
server/notify.js       email notifications and weekly digest
server/jobs.js         durable SQLite job queue with retries
public/                index.html, styles.css, core/sheet/pages/pages2/settings/main .js
scripts/backup.js, scripts/restore.js
```
Realtime collaboration uses Server-Sent Events (live record updates, presence, activity). Concurrent edits are protected by record versions (409 on conflict).

## Backup and recovery
* Per workspace: daily automatic snapshots + manual snapshots (Settings → Backup & recovery) with one-click restore (a safety snapshot is taken first), download as JSON.gz. Deleted records sit in Trash until emptied. The AI cleaner snapshots before every apply and supports undo.
* Whole database: `node scripts/backup.js` (or the owner button) writes a consistent `VACUUM INTO` copy, gzips it, records a SHA-256, uploads to S3 if configured, prunes old ones.
* Restore the whole DB: stop the server, `node scripts/restore.js backups/<file>.sqlite.gz` (validates integrity, prints counts), then `--yes` to apply. The old DB is kept as `.before-restore-*`.

## Security notes
scrypt password hashing; httpOnly + SameSite=Lax cookie sessions (token stored hashed); CSRF header + Origin check; rate limits and account lockout; email-enumeration-safe reset/login; TOTP 2FA with recovery codes; CSP without inline scripts; secrets encrypted at rest (AES-256-GCM); SSRF-guarded outbound requests; CSV formula-injection guard; all SQL parameterized.

## Tests
`npm test` runs 21 automated tests (auth, 2FA, CSRF, roles, tenant isolation, records, SSE, webhooks with signature verification, Slack, Google OAuth/Sheets, AI cleaner, automations, snapshots/restore, DB backup + S3 SigV4 vs the AWS published test vector, TOTP vs RFC 6238).
`node e2e/smoke.mjs` drives the UI in a real browser (needs Playwright and a running server).

**Honest limits of what was verified:** the third-party services (Google, Slack, Anthropic, an SMTP server, S3) were tested against local mock servers that speak the same protocols, not against the live services, because no credentials were available. Request formats follow the public API docs, but do a first live test with your own credentials (Connect Slack, Connect Google, run one AI analysis, send one invite, run `scripts/backup.js` with S3 set). The Docker image was not built in the authoring environment (no Docker daemon); the Dockerfile is straightforward but run `docker compose build` once to confirm.

## Deployment notes
SQLite means **one app instance** per database (rate-limit counters and SSE connections are in-memory). Put it behind HTTPS (Caddy/nginx/Cloudflare) and set `TRUST_PROXY=true`. For multi-instance scale you would move to Postgres and Redis; the code is organised so that is a contained change.
