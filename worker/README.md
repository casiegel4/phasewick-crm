# Phasewick CRM on Cloudflare Workers (free plan)

Runs the same app as `../app` on one Worker plus one SQLite-backed Durable Object (`CrmDO`, binding `CRM_DO`, instance name `main`). No paid features.

## Layout
- `src/index.ts` front Worker (sets `x-client-ip` from `cf-connecting-ip`, forwards to the DO) and the `CrmDO` class.
- `src/sqlite-shim.ts` better-sqlite3-compatible API over `ctx.storage.sql` (and over better-sqlite3 in tests).
- `src/mini-fastify.ts` Fastify-compatible adapter over `Request`/`Response`, with `inject()`.
- `src/app.ts` app wiring; `security.ts` PBKDF2/sessions/CSRF; `do-seed.ts` staged seeding.
- Shared from `../app/src`: records, features (respond-by, profile, dashboard), backup (`/api/backup/export` and `/api/backup/restore`, restore runs in one `transactionSync`) and admin (`GET /api/permissions`, `POST /api/users/:id/reset-password`, which gets this Worker's PBKDF2 `hashPassword` through deps).
- `scripts/build-assets.mjs` embeds `../app/public`, migrations and fixtures into `src/generated/` (gitignored).
- `scripts/load-test.mjs` local-only load test (see "Load test").
- `scripts/blackbox.mjs` live black-box suite (login, Viewer 403 matrix, CSRF, cookies, import/export).

## Commands
- `npm run build:assets` then `npm test` and `npm run typecheck` (checks `src/`, `tsconfig.json`).
- `npm run dev` (wrangler dev, needs `.dev.vars`, gitignored).
- `npm run bundle` creates `dist/index.js` offline (`wrangler deploy --dry-run --outdir dist`).
- Black-box: `ADMIN_EMAIL=.. ADMIN_PASSWORD=.. VIEWER_EMAIL=.. VIEWER_PASSWORD=.. node scripts/blackbox.mjs https://host` (signs in 3 times). `VIEWER_*` must be a Viewer account (for example `SEED_EXTRA_ROLE=Viewer`); the `SEED_VIEWER_*` login is a Manager.

## Load test (local only)
`npm run load-test` (after `npm ci` in both `app/` and `worker/`) acts like 15 people using the app at once for 30 seconds: login, bootstrap, Home dashboards, search and pursuit list. It prints p50 and p95 latency and the error count for each step, and exits with 1 if anything failed.

- It cannot be pointed at the live site. It takes no address; it starts its own `wrangler dev --local` on `127.0.0.1` with a throwaway database, and deletes that database when it ends. It does not read `.dev.vars`.
- All data is made up. AI questions go to a stand-in inside the script, and no mail sender is attached, so nothing is sent or paid for.
- Options go after `--`, for example `npm run load-test -- --users 30 --seconds 60`. `--think` sets the average pause between one person's steps (500 ms) and `--pursuits` the made-up pursuits added (300). `--help` lists them.
- Compare runs from the same computer, for example before and after a change. The numbers leave out internet travel time and Cloudflare's own limits, so they are not what a live visitor sees.

## Config
Vars: `APP_NAME=Phasewick`, `DEMO_MODE=1`, `PUBLIC_URL`, `SEED_ADMIN_EMAIL`, `SEED_VIEWER_EMAIL`, `SEED_VIEWER_NAME`, optional `LOGIN_RATE_LIMIT`, optional `OWNER_EMAIL` (moves the account owner, the one user who sees everyone's activity; applied when the object starts and again once first-run seeding finishes; see "Activity visibility" in [app/README.md](../app/README.md)).
Instance options (optional): `SET_ASIDES_ENABLED` (default `1`; `0` hides every set-aside control in the UI — data, the DB column and the API are unchanged, so turning it back on restores everything), `FINANCIALS_BY_CLIENT_ENABLED` (effective only when `CLIENTS_ENABLED` is also on; adds `clientId` filtering on `GET /api/financials`, `GET /api/financials/by-client`, and the Client selector and By client card on the Financial view), `CLIENTS_ENABLED` (default off; enables the Clients list, client pages and the pipeline's Client column/filter; also enables client contacts — contacts can belong to a client, siloed per client, with People, Files and Activity tabs on the client page and a Client column/filter on the global Contacts page; no separate env var).
AI (optional): `AI_ENABLED` (`0` turns it off), `AI_ASSISTANT_ENABLED` (default `0`; `1` enables the in-app Ask AI assistant drawer and `POST /api/ai/ask` for Admins and Editors; off, the route returns 404 and bootstrap/status stay unchanged), `AI_PROVIDER` (`anthropic`, the default, or `openrouter`), `AI_MODEL` (the one model every AI feature uses; default `claude-haiku-5-5`, or `anthropic/claude-haiku-5-5` on OpenRouter), `AI_DAILY_CAP` (200), `AI_RATE_PER_MINUTE` (6 per user), `AI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS`, `AI_MAX_TOKENS`, `AI_PRICE_IN_PER_MTOK`, `AI_PRICE_OUT_PER_MTOK`. AI stays off until the provider's key secret is set (`ANTHROPIC_API_KEY`, or `OPENROUTER_API_KEY` with `AI_PROVIDER=openrouter`); until then Ask AI says AI isn't set up. There is no model picker in the app.

Session and CSRF cookies are `Secure` by default (and the app sends an HSTS header). Browsers will not keep a `Secure` cookie over plain `http://`, so for `wrangler dev` over http set `COOKIE_SECURE=false` (for example in `.dev.vars`). Never set it in production.
Sign-in security (optional): `SSO_REQUIRED` and the `OIDC_*` vars, the same as the Node app; see [docs/auth.md](../docs/auth.md).
Integrations (optional): `SAM_MAX_REQUESTS`, `SAM_PAGE_SIZE`, `SAM_TIMEOUT_MS`. The SAM.gov feed stays off until the `SAM_GOV_API_KEY` secret is set; GovWin is a stub behind `GOVWIN_*`. The daily pull runs from the cron trigger in `wrangler.jsonc` (`0 11 * * *`). That one trigger also runs the agreement expiry follow-ups. Without the key, `scheduled()` runs only the expiry sweep and makes no outside call. See [docs/integrations.md](../docs/integrations.md).
Secrets (never commit): `SEED_ADMIN_PASSWORD`, `SEED_VIEWER_PASSWORD`, `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY`, `MFA_ENCRYPTION_KEY`, `OIDC_CLIENT_SECRET`, `SAM_GOV_API_KEY`, `GOVWIN_CLIENT_ID`, `GOVWIN_CLIENT_SECRET`, `GOVWIN_USERNAME`, `GOVWIN_PASSWORD`.

One-shot extra Admin (optional, after normal seed is complete): plain vars `SEED_EXTRA_ADMIN_EMAIL` and `SEED_EXTRA_ADMIN_NAME` (default `"Shared admin"`), secret `SEED_EXTRA_ADMIN_PASSWORD`. When both email and password are set, the Worker adds one normal Admin (`is_owner=0`) without touching any other user or setting. Operator note: remove the password secret once that login exists.

## Deploy
`wrangler deploy` with `CLOUDFLARE_API_TOKEN`, then `wrangler secret put SEED_ADMIN_PASSWORD` and `SEED_VIEWER_PASSWORD`. First deploy applies migration `v1` (`new_sqlite_classes`). The first request seeds the admin and the `SEED_VIEWER_*` demo login (Ray) as a Manager: every record right, no Settings (idempotent, one password hash per request). An instance seeded earlier, where that login is still a Viewer, changes it to Manager once on its next start and logs it; an Admin's later change on the Users page is kept.

## Owner-only seed (optional)
`SEED_MODE=owner_only` runs migrations, then seeds one Admin owner only: no `fixtures/seed.json` sample partners, contacts or pursuits, and `SEED_VIEWER_*` / `SEED_EXTRA_*` are ignored. The owner's email and name come from the `SEED_OWNER_EMAIL` and `SEED_OWNER_NAME` secrets and the password from `SEED_ADMIN_PASSWORD`. If `SEED_OWNER_EMAIL` or `SEED_ADMIN_PASSWORD` is missing, the database stays empty and seeding is not marked complete, so a later request can finish it once they are set. Pair it with `REQUIRE_MFA`, `STRICT_PASSWORDS`, a tighter `SESSION_TTL_HOURS` / `LOGIN_RATE_LIMIT` and optional `LOCKOUT_*` for a live site; the owner is seeded with `must_change_password=1`.


## Known differences from the Node app
- PBKDF2-SHA256 at 100,000 iterations (the Workers WebCrypto cap; about 1.2 ms CPU measured). Hash format `pbkdf2$iterations$salt$hash`. Node scrypt hashes are not portable; users are re-seeded.
- Times are UTC.
- Seeding is staged across the first requests.
- Login rate limit is in memory in the DO and resets when the DO restarts.
- Static assets are embedded in the script, not served from the assets binding. They send an ETag and `Cache-Control: no-cache`, except when the URL carries the current `?v=<hash>`: then `public, max-age=31536000, immutable`. Pages send `no-store` and load scripts, styles and brand images as `?v=<hash>`, taken from the embedded ETag (the Node app hashes the file on disk).
- Free plan limits apply: 100k requests/day, 100k DO rows written/day.


## Welcome email (optional)
`WELCOME_EMAIL_ENABLED=1` (plus the `EMAIL` send_email binding) sends a branded welcome email with the starting password when an Admin creates a user, and forces a password change on first sign-in. The `--email-assets` build option attaches the Phasewick Guide PDF and logo from `src/brands/iqsig/email-assets/`; those files are not in this repository yet, so until they are added the build embeds none and says so. See [docs/welcome-email.md](../docs/welcome-email.md). Off by default.
