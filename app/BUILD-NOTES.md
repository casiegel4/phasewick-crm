# Build notes: Phase 1

## Client hub: contacts belong to a client (no new env var; gated on `CLIENTS_ENABLED`)

### What changed
- **Migration `035_contact_client.sql`** (additive only): `ALTER TABLE contacts ADD COLUMN client_id INTEGER NULL` plus `idx_contacts_client`. Registered automatically (`app/src/db.ts` and `worker/scripts/build-assets.mjs` both auto-discover `*.sql` files; no manual list to update). `app/src/backup.ts`: `035_contact_client.sql` appended to `TRAILING_OPTIONAL_MIGRATIONS` (older backups without it still restore), `checkRow` validates `contacts.client_id` is null or a positive integer, and `clearMissingLinks` nulls `contacts.client_id` when the client is not in the backup (same pattern as `pursuits.client_id`).
- **No new env var.** The whole feature is gated on the existing `CLIENTS_ENABLED` (`config.clientsEnabled`); with it unset, `/api/bootstrap`, `/api/contacts*`, exports, imports and backups are unchanged and contact objects never gain a `client_id`/`client_name` key.
- **`app/src/clients.ts`**: added `enrichContactsWithClient(db, contacts, user)`, mirroring `enrichPursuitsWithClient`, which adds `client_id`/`client_name` (null when none) and silos out (omits) any contact tied to a client the caller cannot see (`canSeeClient`). `GET /api/clients/:id` now also returns, all respecting existing visibility:
  - `contacts`: this client's own contacts, enriched, sorted by name.
  - `pursuitContacts`: contacts referenced on this client's visible pursuits that are tied to no client (`id, name, role, org, email, phone, pursuitIds`).
  - `partners`: partners referenced as prime or in the partner list of this client's visible pursuits (`id, name, type, pursuitIds`).
  - `followups`: follow-ups whose pursuit is one of this client's visible pursuits or whose contact is one of this client's contacts, open first by due date then done (most recent first), capped at 200.
  - `recentActivity`: now also includes `entity = 'contact'` rows for this client's contacts (still newest-first, capped at 50).
  - `DELETE /api/clients/:id` now also sets `client_id = NULL` on that client's contacts in the same transaction (contacts are kept and return to the global Contacts page); the delete-confirm text in `app/public/clients.js` says so.
- **`app/src/app.ts` / `worker/src/app.ts`** (generic contacts routes, only when `clientsEnabled`): `POST /api/contacts` and `PUT /api/contacts/:id` accept an optional `client_id` (or `clientId`): `null`/`""` clears it, otherwise it must be a client the caller can see (reusing `validatePursuitClientId`, which is already generic — 400 invalid, 404 not visible/unknown), stored as a raw `contacts.client_id` column (not a `COLLECTIONS` field, so off-mode `cleanInput`/`fromRow` behavior is untouched) with an activity log entry ("Assigned contact ... to client #N" / "Unassigned contact ... from client"). `/api/bootstrap` and contact create/update/get responses route through `enrichContactsWithClient`, which also means a contact tied to a client the caller cannot see now 404s on `GET`/`PUT`/`DELETE /api/contacts/:id` (silo), while untied contacts are unaffected.
- **`app/src/ai-assistant.ts`**: the `client` context now lists this client's contacts (name, role, org only); the `contact` context adds `Client: <name>` and 404s when the contact's client is not visible to the caller.
- **`app/public/clients.js`** (client page, only when `clientsEnabled`): new tabs after Pursuits — Contacts (count), Follow-ups (open count), Partners (count), Documents (count) — ahead of the existing Activity and Settings tabs; Pipeline stays the default tab and the KPI strip and Files card are unchanged.
  - Contacts tab: table (Name linking to `#/contact/<id>`, Role, Organization, Email, Phone, Owner), "Add contact" (preselects this client via `A.openContactForm`), per-row Edit and "Remove from client" (confirm; `PUT` `client_id: null`; contact stays on the global Contacts page), plus a read-only "Also on this client's pursuits" list from `pursuitContacts`.
  - Follow-ups tab: compact table with the existing `fu-new`/`fu-edit`/`toggle-followup` actions ("Add follow-up" presets `data-pursuit` only when the client has exactly one pursuit).
  - Partners tab: read-only table (Name linking to `#/partner/<id>`, Type, linked pursuit titles).
  - Documents tab: a note pointing to the Files card for uploaded client files.
  - Header actions gain "View in Financials" (only when `A.db.financialsByClient`), reusing the existing `#/financial?clientId=<id>` route unchanged.
  - Every mutation here (contact add/edit/remove, follow-up add/edit/toggle) already flows through the shared `save()` helper (`A.refresh()` then `A.render()`), which re-renders the client page since the hash is unchanged.
- **`app/public/client.js`** (global Contacts page, only when `A.db.clientsEnabled`): adds a "Client" column (link to `#/clients/<id>`, blank when none) and a Client filter chip (All clients / No client / each visible client) to the Contacts list; `contactForm` gets a "Client" select (None + `A.db.clients`, sending `client_id`) and a new `A.openContactForm(rec, defaults)` entry point for presetting a client; the contact record page shows a "Client: <link>" row when set. With `clientsEnabled` off, the Contacts page, form and record page render exactly as before, and the default view still lists every contact the user can see.
- Tests: `app/test/contact-client.test.ts` (mirrored in `worker/test/contact-client.test.ts`) covers the migration, flags-off byte-identical behavior, contacts CRUD with `client_id`, silo isolation for an own-records-only Member, `GET /api/clients/:id`'s new fields with no cross-client leak, client delete unlinking contacts, backup round-trip/old-backup-restore/missing-client-nulls, backup validation, and the AI client/contact context. `app/test/backup.test.ts` and `worker/test/backup.test.ts`: the migration-suffix slice test extended from `slice(0, -10)` to `slice(0, -11)` (ten trailing-optional migrations). `app/test/clients-ui.test.ts`: new VM-based tests render the Contacts/Follow-ups/Partners/Documents tabs and assert escaping of contact, partner, pursuit and document names.
- Contacts tab also has an "Assign existing contact" picker (contacts tied to no client that the user can edit; `PUT client_id`), and "Remove from client" only shows when the user can edit that contact.
- Contacts CSV export (`/api/export/contacts`, `clientsEnabled` only) leaves out contacts tied to a client the caller cannot see (`siloContacts`); its columns are unchanged.
- Known gap: global search (`/api/search`) still lists contact names/roles/orgs regardless of client visibility (it has no per-record visibility for any type today).

## Financials per client (`FINANCIALS_BY_CLIENT_ENABLED`)

### What changed
- Added `FINANCIALS_BY_CLIENT_ENABLED` (default off; effective only when `CLIENTS_ENABLED` is also on) -> `config.financialsByClientEnabled` in `app/src/config.ts` and `worker/src/config.ts`.
  - `/api/bootstrap` includes `financialsByClient: true` only when effective (key absent when off).
  - `GET /api/financials` accepts optional `clientId` (visible client id or `unassigned`) when effective, returning `client: { id, name }` alongside the filtered `aggregateFinancials` output (404 `"Client not found."` for unknown/not-visible ids; ignored when off).
  - Added `GET /api/financials/by-client?period=...&closed=...` (404 when not effective), returning per-client totals sorted by TCV descending using `aggregateFinancials`.
  - Financial view (`app/public/client.js`) adds a Client selector next to the period control (persisted in the URL hash query), updates the heading to `Financials · <client>`, and renders a "By client" summary card when "All clients" is selected. Unfiltered /api/financials totals stay team-wide as on main; the client filter and By client card use per-user client visibility.
- Enabled per site in that site's wrangler config.

## Ask AI assistant (`AI_ASSISTANT_ENABLED`)

### What changed
- Added `aiAssistantEnabled` to `Config` (`app/src/config.ts` and `worker/src/config.ts`), parsed from `AI_ASSISTANT_ENABLED` (off by default). With the flag off, `POST /api/ai/ask` is not registered (404), `/api/bootstrap` omits `aiAssistant`, and `/api/ai/status` and `/api/ai/usage` stay byte-identical.
- Added `app/src/ai-assistant.ts` (shared by `app/src/app.ts` and `worker/src/app.ts`) implementing `POST /api/ai/ask` through the existing `callClaude` path (`feature: "assistant"`, per-user rate limit, daily cap, no question/answer stored in `ai_usage`). Uses `assistantRoleOk` (Admin, Editor, Manager allowed; Member and Viewer 403; `aiRoleOk` for other AI features is unchanged). Supports `pursuit`, `partner`, `contact`, `client` (when `CLIENTS_ENABLED`), and `pipeline` contexts built server-side strictly from records the caller can see (`canSeePursuit` / `canSeeClient`), wrapped in a fresh nonce-delimited `<crm_data>` block with NFKC normalization, `Cf`/invisible-separator removal, confusable `<...crm` lookalike neutralization, `<`/`>` -> `‹`/`›` replacement on untrusted record text, and `AI_MAX_INPUT_CHARS` truncation.
- Added `app/public/ai-assistant.js` and CSS in `app/public/styles.css` (top-bar "Ask AI" launcher, right-side modal drawer with focus trap, Esc close, context switcher, starter questions, inline error display, and record-header "Ask AI" buttons on pursuit, partner, contact, and client pages for Admin/Editor/Manager when `AI_ASSISTANT_ENABLED` is on; dark mode, mobile full-width, print hidden, CSP-safe).
- Turned on per site with `AI_ASSISTANT_ENABLED`. No new migration.

## Alex's suggestions, phase 1 (November 10, 2026)

### What changed
- Respond-by and the Dashboard split response deadlines into RFI / Market Survey / Sources Sought and Solicitation, each with its own due and overdue view; Partner requests keep their own group. New kind `Market Survey` (migration `012_response_market_survey.sql` rebuilds `responses` with a wider CHECK; every row is copied).
- Pending Award stage after Submitted, still open, and not penalized on time to due date. The stage order is `STAGES` in `src/pipeline.ts`, sent to the browser by `/api/bootstrap`.
- Phase entry dates on pursuits (`stage_entered` plus a `stages` log), backfilled from `created` (then `updated_at`, then `created_at`), stamped on every stage change, and shown as "Capture: 12 days". SharePoint folder link on pursuits, http(s) only, checked on the server. Migration `009_pipeline_phases.sql`.
- Financial tab under Work with total contract value, our work-share value and a contract/funding type; IDIQ, GWAC, unfunded or no value is a labelled $1 placeholder that wins over everything else. Manual entry only. Migration `010_financial.sql`.
- Division supported on contacts (`011_contact_division.sql`), a Touchpoints tab stored in the existing `contacts.log` list, and `POST /api/contacts/:id/touchpoints`, which completes only the follow-up it names. Follow-up rows link to their contact.
- Partner CSV import maps Top capability 1 to 3 in file column order; duplicates by normalized company name are skipped as before.
- The match score is documented in `README.md` and in the score tooltip.

### Not done here
- Partners, agreements, subcontracts and consortium changes (spec sections 3 to 6) are on a separate branch. The partner SharePoint link waits for that branch.
- Outlook, SharePoint API, five-year forecast, Acquisition Forecast and financial document import are deferred.

## Sign-in security: MFA, single sign-on, password change (November 9, 2026)

### What changed
- Authenticator-app MFA (TOTP) with a QR code, 10 hashed one-time recovery codes, a replay guard, and wrong codes counted toward the lockout.
- Admin setting to require MFA for everyone (Settings > Security). Admins can reset a person's MFA from the Users page.
- OIDC single sign-on (PKCE, state, nonce, signature checks) for Entra ID, Okta, Google Workspace and other providers, set only by environment variables. It can add people on first sign-in, map provider groups to roles, and be required (Admins keep a password-plus-MFA way in).
- Account security page for everyone: change password, set up or turn off MFA, make new recovery codes.
- Activity log entries for sign-ins by method, failures, MFA and SSO events. Migration `008_mfa_sso.sql` (additive). The same code runs in the Worker.
- Setup guide: `docs/auth.md`.

### What was verified
- 33 new tests in each of `app/` and `worker/`. They cover the RFC 6238 vectors, the QR encoder, encryption at rest, every MFA flow, required MFA, password change, and SSO against a fake provider: bad state, nonce, signature, audience, expiry, domain, JIT, linking, role mapping and break-glass.
- Both full suites and both typechecks pass.
- QR codes were checked with an outside decoder.

### Not done
- SAML (OIDC covers the three providers above).
- WebAuthn and passkeys.
- Testing against a live identity provider. That needs IQ Sig's tenant.

## Backup and restore: fixes from the Gauge review (October 29, 2026)

### What changed
- **Invalid JSON is refused (was Medium).** `validateBackup` now parses every JSON-text column in the restored tables: `partners.caps`, `vehicles`, `history`; `contacts.log`; `pursuits.partners`, `contacts`, `history`; `company_profile.naics`, `set_asides`, `vehicles` (the list columns come from `COLLECTIONS` and `JSON_EXTRA` in `records.ts`, so a new list field is covered too). Lists must be JSON arrays of text, history and logs JSON arrays of objects. `settings`, `team`, `import_batches`, `responses`, `followups` and `ai_suggestions` have no JSON columns. The error names the table, row and column, never the value.
- **Second layer:** after the inserts and inside the same transaction (`transactionSync` in the Durable Object), `restoreBackup` reads the data back through `getProfile`, `list`, `withScores`, `withAiSuggestions`, `listResponses` and `listFollowups`, and checks every list field is an array. If anything throws, the whole restore rolls back.
- **Lows:** fixed-choice columns are checked against the app's lists (`oneOf` fields in `COLLECTIONS`, plus `RB_KINDS` and `RB_STATUSES`; empty stays allowed where the edit form allows it). Record ids must match `^[A-Za-z0-9_-]{1,64}$`. The profile row must pass `cleanProfile`. Links to records missing from the file are cleared (single links become empty, list links drop the missing ids), and the dry run returns `cleared`, shown in the status line and recorded in the restore's activity entry. The browser now checks the compact request body against the server's 6 MB limit instead of the pretty-printed file size. The preview table's headers no longer wrap mid-word at 360 px.
- No migration added; the highest is still `004_role_permissions.sql`.

### What was verified
- App: `npm run typecheck` clean, `npm test` **368 of 368** (5 new in `test/backup.test.ts`). Worker: `npm run typecheck` clean, `npm test` **361 of 361** (6 new, one through the fake Durable Object storage), `wrangler deploy --dry-run` OK. `tsc --noUnusedLocals --noUnusedParameters` clean in both.
- Not checked in a real browser this round (the client change is the size check and one status sentence).

## Backup and restore (October 29, 2026)

### What changed
- **`src/backup.ts`** (shared with the Worker): `GET /api/backup/export` and `POST /api/backup/restore`. Behavior is described in the README under "Backup and restore". In short: export is every table except `sessions`, with `users.password_hash` left out. Restore validates format, version, migrations, tables, columns and value types, refuses fixed permission cells, needs the typed phrase `RESTORE`, replaces only the CRM data tables in one transaction, and leaves users, sessions, the activity log and `ai_usage` alone.
- **New permission key `backup`** in `src/permissions.ts`: Admin only and locked, like `manageUsers`, so no migration was needed (the `role_permissions` table stores only overrides, and a `backup` override is refused). The matrix shows it as "Back up and restore". Activity actions `backup_export` and `backup_restore`.
- **Settings, Backup and restore** (`#/settings/backup`): a download button, then a file picker that runs the dry run, shows the row counts now and after, and enables the red Restore button only once `RESTORE` is typed.
- **Fixed:** `app/node_modules` was out of date with the lockfile (Fastify 4 instead of 5), so `npm run typecheck` failed on `@fastify/static` types before any change. `npm install` from the lockfile fixed it; no package or lockfile change.

### What was verified
- `npm run typecheck` clean, `npm test` **363 of 363** (7 new in `test/backup.test.ts`, plus the capability lists in 4 existing tests). Worker: `npm run typecheck`, `npm test` **355 of 355** (8 new, one of them through the fake Durable Object storage), and `wrangler deploy --dry-run`.
- Not checked in a real browser this round.

## Rebrand: the product is now Phasewick (October 27, 2026)

### What changed
- **Name.** `DEFAULT_APP_NAME` in `src/config.ts` is now "Phasewick", and so is the `client.js` fallback title. `APP_NAME` still overrides it. "IQ Sig" stays only where it means the customer (the README intro, the never-commit rules). The package is renamed `phasewick`, and CSV exports are named `phasewick-<kind>-<date>.csv`. Internal keys are unchanged (`iqsig_sid` and `iqsig_csrf` cookies, `iqsig-…` browser storage keys), so nobody is signed out and saved theme and "What's new" choices survive.
- **Logo** in `public/brand/`, all hand-written SVG with no fonts or network: `phasewick-mark.svg` (indigo tile, three centered phase rings, a wick line from an orange center dot up to a second orange dot; Cole picked this design, "E2", on Oct 27), `phasewick-logo.svg` and `phasewick-logo-dark.svg` (mark plus wordmark; Manrope, open font license, converted to outlines; the dot of the i is orange), and `favicon.svg` (two heavier rings so it reads at 16 px). PNGs: `favicon-32.png`, `apple-touch-icon.png` (180, full-bleed and opaque for iOS), `icon-512.png`, `og-card.png` (1200 × 630 with the tagline "Your next follow-up, first."), plus `favicon.ico` (16, 32, 48). `brand-sheet.html` shows the variants, colors with hex values, type and usage notes. It is not linked from the app.
- **PNG script:** `python3 scripts/render-brand-pngs.py` renders each SVG in headless Chrome at 2× to 16× its final size and scales it down with Pillow. It runs offline.
- **App wiring.** The "IQ" text tile is replaced by the mark (`<img src="/brand/phasewick-mark.svg" alt="">`, next to the `APP_NAME` text) in the sidebar, the mobile header, and the sign-in and sign-out pages. The navy tile works on both themes, and dark mode adds a faint hairline ring. All three pages have the favicon, apple-touch-icon, description and Open Graph and Twitter card tags. `/favicon.ico` is served from `brand/`.
- **Public files vs. protected app.** Static files (scripts, styles, `/brand/*`) were already public, and every API route and `/` still need a session. The rule that keeps the raw page templates (`/login.html` and the others) from being served now allows plain HTML under `/brand/` (for the brand sheet). It normalizes the path first, so `/brand/../login.html` is still refused.
- **`PUBLIC_URL`** (optional, new): an http(s) origin that makes `og:image` absolute for link previews. Anything else is ignored, and without it the URL is relative. `.env.example` is unchanged; the setting is documented in the README.
- **Sign-in page:** a centered card with the mark, the product name, the tagline, a divider, the form, and a footer with the lockout note, the sample-data badge and the `DEMO_MODE` line. The labels, focus rings and `autofocus` are unchanged, and the text colors keep at least 4.5:1 contrast in both themes (muted text is 5.8:1 on white and 7.3:1 on the dark card). The sign-out page matches it.
- **Small fix:** the hidden "Skip to content" link's large shadow was bleeding a faint gray smudge into the top-left corner. The shadow is now shown only when the link has focus.
- **What's new:** "Meet Phasewick: new name and logo." (2026-10-27) is the newest item, so the note shows again for everyone.

### What was verified
- `npm run build` is clean. `npm test`: **41 of 41 pass** (6 new in `test/brand.test.ts`):
  - The default name is Phasewick, and `APP_NAME` still overrides it.
  - `PUBLIC_URL` keeps only an http(s) origin and makes `og:image` absolute.
  - Without a session, `/login`, `/logout`, every brand file, `/favicon.ico`, the scripts and the styles return 200 with the right content type. `/` redirects to `/login`, and the API returns 401.
  - The raw templates return 404, including `/brand/../login.html`, `/brand/%2E%2E/index.html` and `/brand/..%2Flogout.html` sent unnormalized over a real socket. With the normalization removed, this test fails.
  - The signed-in page has two mark images (sidebar and mobile header), and the PNGs have the expected pixel sizes.
  - Two existing tests were updated: the default title and the first What's new item.
- Headless Chrome screenshots: the sign-in page in light, dark and at 390 px; the sign-out page; the app shell header and sidebar in light, dark and at 390 px (from a scratch preview server, so the API was absent); the brand sheet; and the 16 and 32 px favicons zoomed in.

### Not changed
- `demo/` (the "IQ Sig Workspace" clickable prototype) and `docs/build-plan.md` still use the old name. They predate the rebrand and are outside `app/`.

## Demo hardening for one outside Viewer (October 27, 2026)

### What works
- **Viewer is strictly read-only.** A server-wide check refuses every POST, PUT, PATCH and DELETE from a Viewer (403), apart from sign-in and sign-out. This also covers routes added later. `GET /api/import/targets` and `/api/import/batches` are now refused for Viewers too. Users, Activity log and Export were already refused. The nav hides Import, Activity log and Users, and the profile opens read-only.
- **What's new note** at the top of the app, from `fixtures/whats-new.json` through `GET /api/whats-new` (signed-in users only). The file is read on every request, and bad entries are skipped. Dismissing is per user and stored in the browser (`localStorage`), not on the server, so a Viewer still never writes. A newer item brings the note back. It is seeded with the milestone 1 and milestone 2 features.
- **`npm run create-user -- --email X --role viewer --name "Ray"`** (`src/create-user.ts`): the password comes only from `CREATE_USER_PASSWORD`. A `--password` option is refused, and the password is never printed. It is idempotent: an existing email is left unchanged (password and role), with a note if `--role` differs. Creating a user is logged as `user_create`.
- **`APP_NAME`** (default "Phasewick" since the rebrand above) sets the product name on the sign-in, header, sidebar, footer, sign-out page and browser tab. It is HTML-escaped and filled in on the server. The raw `/index.html`, `/login.html` and `/logout.html` files are no longer served directly, so the placeholders never show. **`DEMO_MODE=1`** adds "Demo on fictional data" to the sign-in page. `GET /api/app-info` returns both settings.

### What was verified
- `npm run build` is clean. `npm test`: **35 of 35 pass** (7 new tests in `test/viewer-demo.test.ts`):
  - A Viewer gets 403 on Users, Import (targets, batches, preview, commit, undo), all three exports, the Activity log, profile save, and every write on partners, contacts, pursuits, Respond-by and follow-ups, plus an unknown route. The activity log, users and import batch are unchanged afterwards.
  - The Viewer's `/api/auth/me` permissions are all false, so the nav items are hidden.
  - The Viewer gets 200 on the dashboard, bootstrap, pursuits, partners, contacts, responses, follow-ups, profile and what's new, and can sign out.
  - The other tests cover What's new ordering and authentication, `APP_NAME` escaping on the sign-in page and header, the `DEMO_MODE` footer, and 404 on the raw HTML files.
  - `createUser` creates a user once and is idempotent. A CLI run (in-memory DB) refuses `--password`, fails clearly without `CREATE_USER_PASSWORD`, and never prints the password.
- Built server on port 3199 with an in-memory DB, `APP_NAME` and `DEMO_MODE=1`: the sign-in page showed the name and the footer, and `/login.html` returned 404. The server was then stopped.
- **Not checked:** the What's new note was not tried in a real browser this round. `.env.example` was left unchanged; the new settings are listed in the README.

## Milestone 2: dashboard, Respond-by queue, "Our profile" (October 27, 2026)

### What works
- **Migration `002_respond_profile.sql`** adds the `responses` (Respond-by) and `followups` tables and a single-row `company_profile` table. It moves any profile already stored in `settings` into the new table.
- **Seed:** `fixtures/seed.json` now also has the demo's 29 follow-ups and 8 Respond-by items (regenerated with `scripts/convert-demo-seed.cjs`; existing records unchanged). Due times are stored as hour or day offsets, so the countdowns always look current. Databases seeded at milestone 1 get these items once on the next `npm run seed`, and only if the sample pursuits are still there.
- **Server-side match scoring** (`src/scoring.ts`): the demo's five factors with the same weights (NAICS 30, set-aside 25, route and vehicle 20, partner coverage 15, time to due date 10), 0 to 100 total, the Strong/Fair/Weak bands, and the same "Why this score" reasons. Every pursuit returned by `/api/bootstrap` and `/api/pursuits` includes `score`. The browser no longer computes scores.
- **Our profile:** `GET /api/profile` and `PUT /api/profile`. Only Admin and Editor can save. NAICS codes must be 6 digits, set-asides must be from the eligibility list, and duplicates are removed. Saving rescores every pursuit on the server and returns which scores moved (from and to). The edit is logged as `profile_edit` with a field diff; saving with no changes is not logged. The editor dialog matches the demo; Members and Viewers get a read-only view.
- **Respond-by queue** (`#/respond`, `public/respond.js`, API in `src/features.ts`):
  - Add, edit and delete, with validation and field messages (title, type, a real local date and time, an owner from the team, an existing linked pursuit, length limits).
  - A live countdown colored by urgency (overdue, under 24 hours, under 3 days, later), refreshed every 30 seconds. The nav shows a badge with the number of urgent items.
  - Filters by owner and status, plus "Hide sent and skipped".
  - Status flow New, Drafting, Ready for review, Sent, Skipped through `POST /api/responses/:id/status`. Each change shows a toast with Undo. Saving a draft on a New item moves it to Drafting.
  - "Mark as sent" opens a confirmation that says nothing is sent. The server refuses to set Sent without `confirm: true` and cannot set it from the edit form. It only records who marked it and when, and the response says "Nothing was sent by this app." Leaving Sent clears that record.
  - The draft reply dialog has the note "Draft only: a person must review and edit before anything is sent." and a Copy button. Drafts are fixed placeholder templates (no AI).
  - Every create, edit, status change and delete is in the activity log.
  - Roles: Viewers are read-only (they can open and copy drafts), and Members can change only items they added.
- **Follow-ups:** `GET /api/followups` and `POST /api/followups/:id/done` (permission-checked and logged). They are shown on the Dashboard with a done checkbox.
- **Dashboard** (`#/dashboard`, now the start page) reads `GET /api/dashboard`. It shows key counts (open pursuits, responses due in 30 days, urgent Respond-by items, overdue follow-ups, win rate), Respond next (3 soonest), Best matches (top 5 open by server score), upcoming due dates (30 days), follow-ups due (overdue and next 7 days) and recent activity. Admins and Editors see the whole team's recent activity; Members and Viewers see only their own, so the activity-log restriction still holds. Sign-in events and IP addresses are left out.

### What was verified (October 27, 2026, in this environment)
- `npm run build` is clean. `npm test`: **28 of 28 pass** (the 20 earlier tests plus 8 new ones in `test/respond-profile.test.ts`). The new tests cover:
  - seed counts and score shape (5 factors, weights add up to 100, a reason for each)
  - Viewer is read-only on the queue, profile and follow-ups
  - Member can change only their own items, and gets 403 on someone else's, on seeded items and on the profile
  - validation messages
  - the full status flow, including Sent refused without confirmation, Sent refused from the edit form, undo clearing the sent record, and the exact activity-log sequence
  - profile rescoring (pursuit o1 drops exactly 30 points when its NAICS code is removed, with the reason text updated, the change logged with a diff, and a no-op save not logged)
  - dashboard content and activity scoping
  - follow-up done logging
- **Live server on port 3100** with a temporary SQLite file inside `app/` and a random `SEED_ADMIN_PASSWORD` set only in the shell. curl confirmed:
  - 401 without a session
  - dashboard counts, top 5 and respond-next
  - create, validation errors, draft (moved to Drafting), status changes, Sent refused without confirmation, Sent with confirmation ("Nothing was sent by this app."), undo and delete
  - profile get, save (9 scores changed) and bad-NAICS rejection, plus "Why this score" reasons on a pursuit
  - a Viewer got 200 on reads and 403 on every write
  - a POST without a CSRF token got 403
  - the activity log listed every step
- **Headless Chrome:** signed in through the real form, then:
  - the Dashboard showed all cards, the top 5 and 3 Respond next items
  - the profile dialog opened and saved
  - the Respond-by queue showed countdowns in every urgency level
  - the draft dialog showed the note and the Copy button
  - Mark as sent showed the "does not send anything" confirmation, then a toast with Undo, and Undo restored Drafting
  - no console errors, and no horizontal overflow at 1366, 820 or 390 px
- The server and Chrome were stopped, and the temporary database, cookies, screenshots and scripts were deleted.

### Not done
- **Not built, as instructed:** the "Import from SAM.gov (sample)" screen (optional, skipped for time), live SAM.gov, GovWin, AI drafting, email sending, and any external network calls.
- **Follow-ups:** no Follow-ups page or add/edit form yet, only the Dashboard list and the done toggle.
- **Undo:** Respond-by delete has a confirmation but no undo (the demo restored a local snapshot). Status changes do have undo. Undoing back to Sent re-records the person undoing as the sender.
- **Respond-by owners** are team members (`team` table), while edit rights follow the user who created the item. Seeded items belong to the admin, so Members cannot change them. Linking users to team members is still open.
- **Respond-by times** are stored as local `YYYY-MM-DDTHH:MM` without a time zone, which assumes the server and the browser share one. That is fine for a single local install.
- **Also not ported yet:** contracts, reports, and global search.

## Milestone 1

### What works
- **Server:** Node 20, TypeScript, Fastify 4 and SQLite (`better-sqlite3` 11; v12 has no Node 20 prebuild and this box has no C++ compiler). Migrations are versioned, settings come from environment variables (`.env.example` only), and `npm start`, `npm run dev`, `npm test`, `npm run seed` and `npm run build` all work.
- **Auth:** email and password with scrypt hashing, sessions stored in the database (hashed tokens, HttpOnly and SameSite=Strict cookie), 15-minute lockout after 5 failures, a per-IP rate limit on login, and a CSRF token on every state-changing request.
- **Roles:** Admin, Editor, Member (adds records, edits and deletes only its own) and Viewer (read-only). Export is limited to Admin and Editor. Admins create users, change roles, unlock, and deactivate or reactivate accounts. The last Admin cannot be demoted.
- **Seed:** `fixtures/seed.json` is converted from `demo/data.js` (8 partners, 18 contacts, 18 pursuits, 4 team members, all fictional). Dates are stored as day offsets. Seeding creates one admin whose password comes from `SEED_ADMIN_PASSWORD`, and stops with a clear message if it is unset.
- **UI:** uses the demo's look (its `styles.css` and `core.js` helpers, dialogs and form engine), with browser storage replaced by API calls.
  - **Pipeline:** board and list views, filters, drag-and-drop or button-based stage moves, pursuit detail with match score and history, and create, edit and delete.
  - **Partners:** card grid, detail view, create, edit and delete, and one-click "TA signed" and "NDA on file".
  - **Contacts:** list with delete.
  - **Import:** CSV wizard (choose file, map columns, preview, confirm), a recent-imports table, and "Undo this import".
  - **Activity log:** filterable, with field-level "what changed" details.
  - **Other pages:** Users (Admin), login and logout pages, light and dark themes.
  - **Layout and states:** responsive (sidebar on desktop, top nav on tablet and phone), with empty, error and read-only states.
- **CSV import:** column mapping is suggested from header names and can be changed. The preview splits rows into new rows, duplicates (already in the CRM or repeated within the file) and problem rows, with a reason for each skipped row. Nothing is written until you confirm. Each confirmed import gets one batch ID, and "Undo" removes exactly that batch. Both steps are logged.
- **CSV export** of partners, contacts and pursuits (Admin and Editor), protected against spreadsheet formula injection, and logged.
- **Activity log:** append-only (database triggers block UPDATE and DELETE). It covers create, edit, delete, import, undo, export, login, logout, failed login, lockout and user changes.
- **Docker:** `Dockerfile` (multi-stage, runs as a non-root user, with a healthcheck) and `docker-compose.yml`.

### What was verified (in this environment)
- `npm install`, `npm run build` (clean `tsc`) and `npm test`: **20 of 20 tests pass.** They cover scrypt hashing, cookie flags, CSRF rejection, lockout after 5 failures (including expiry), the login rate limit, logout, Admin-only user management, the seed counts, Viewer, Member, Editor and Admin permissions, input validation, export escaping, CSV parsing, import preview classification, custom column mapping, batch-exact undo (another import and a hand-entered record survive), import permissions, and activity log content and append-only behavior.
- **Seed** run against a temporary SQLite file: it refused to run without `SEED_ADMIN_PASSWORD`, then succeeded with a random value set only in the shell.
- **Live server on port 3100** (temporary database). curl results:
  - `GET /login` returned 200.
  - `GET /` without a session redirected (302) to `/login`.
  - `GET /api/partners` returned 401 without a session, and 8 partners after signing in.
  - Login without a CSRF token returned 403; a wrong password returned 401.
  - A pursuit stage edit, an import preview and commit, undo, and CSV export all worked.
  - The activity log showed every one of those steps.
  - After logout, the API returned 401.
- **Headless Chrome smoke test:** signed in through the real form and loaded every page with no console errors. Checked screenshots at 1366, 820 and 390 px wide. This caught one bug, a missing helper in `core.js` that broke the pipeline board, which is now fixed.
- The server was stopped, and the temporary database and cookie files were deleted.

### Not done or not tested
- **Docker** files were not built or run here (no Docker available).
- **Not built**, as instructed: SAM.gov pull, GovWin, AI drafting, email sending, and any external network calls.
- **Demo features not yet ported (at milestone 1):** the dashboard, follow-ups, contracts, reports, Respond-by queue, global search and the "Our profile" editor. Milestone 2 above ports the dashboard, Respond-by queue and profile editor.
- **Contacts** can be imported, listed, exported and deleted, but there is no contact create or edit form or activity-log timeline in the UI yet. The API already supports create and edit.
- **Rate limiting and lockout state:** login rate-limit counters are kept in memory (they reset on restart; fine for one server). Lockout is stored in the database.
- **Undo after edits:** undo removes every record in the batch, even ones edited since the import. The confirmation dialog says so.
- **Not built:** password reset and self-service password change (an Admin creates users with a starting password), and nightly backups.
- **Not committed or pushed**, per instructions.


## Server hardening: CUI mode, idle sign-out, visitor addresses, encrypted backups, CI (December 10, 2026)
- **Shared rules (`app/src/hardening.ts`):** `parseHardening` (CUI_MODE, SESSION_IDLE_MINUTES, LOGIN_NOTICE), `cuiProblems` (setting names and reasons, never values), `parseTrustProxy`, and the idle helpers. The Node app and the Worker both read them.
- **CUI mode:** the Node app exits at start and the Worker answers 503 until `MFA_ENCRYPTION_KEY`, secure cookies, an https `PUBLIC_URL` and DEMO_MODE off are in place (Node also: AUTO_SEED off, BACKUP_KEY valid when BACKUP_DIR is set). Forces `requireMfa`, keeps AI off (`loadAiConfig` sets `enabled: false`, `cuiLocked: true`), turns on idle sign-out (15 minutes, at most 30) and the default system use notice.
- **Idle sign-out:** migration `042_session_idle.sql` adds `sessions.last_seen_at`. `loadSession` (app.ts in both runtimes) ends a session idle past the limit, logs it and answers 401 with `code: "idle"`. The browser sends `X-Idle-Ms` (time since real input, shared across tabs) on every API call; only requests within 60 seconds of real input move `last_seen_at`, written at most every 30 seconds. `core.js` warns two minutes ahead and goes to `/login?reason=idle`. `/api/auth/me` returns `idleMinutes`. Backups made before 042 still restore (trailing optional migration).
- **Visitor address:** `TRUST_PROXY` (Node only) feeds Fastify `trustProxy`; `true` is refused. The Worker keeps using `cf-connecting-ip`.
- **Encrypted backups (`app/src/scheduled-backup.ts`):** `BACKUP_DIR`, `BACKUP_KEY`, `BACKUP_EVERY_HOURS`, `BACKUP_KEEP`. SQLite online backup, gzip, AES-256-GCM (`PWBK1` header), mode 600, pruned to the newest N; started from `startScheduledJobs`. `npm run backup:decrypt` restores a file.
- **CI:** `.github/workflows/ci.yml` runs typecheck and tests for `app/` and `worker/`.
- Settings and how to use them: `docs/security.md`.

## Home dashboards (December 29, 2026)
- **Storage:** migration `047_dashboards.sql` (additive) adds saved dashboards and one pipeline record per day. The older `user_layouts` table is untouched. The backup carries both new tables, and backups made before 047 still restore.
- **Permission:** new capability `viewTeam`, shown as "See everyone's pursuits", on by default for all five roles, so nothing changes until an Admin turns it off. Off means only pursuits the person created or is assigned to, on the server, in lists, totals, search, exports and AI. Follow-ups and Respond-by items go through `followupScope` and `responseScope` in `features.ts` (added by, assigned to, or on one of the person's own pursuits), partner counts, contributions and history through `withPartnerStats(db, partners, user)`, and pursuit imports by who ran them. A backup is always complete. An import still says a row is already in the CRM when it matches a hidden pursuit, so duplicates are not made.
- **Own pursuits:** one rule in `records.ts`, `isOwnPursuit`, with `ownPursuitSql` as the same rule in SQL. Assigned means the pursuit's `owner`, the only field that names one of our people. `ownerIdsFor` says which owner values mean an account, read on every request: its own id, and team list entries with its name (none when two active accounts share the name).
- **Pursuit owner:** `owner` holds a `users.id` as text, or an older team list id, as Respond-by items already did; no migration. `listAssignees` says who can be picked (active, role can edit), and an owner who no longer qualifies stays until someone changes it (`pastOwners` in the bootstrap carries the name). In the browser `A.ownerOpts` is the menu and `A.ownerKey` makes both values of one person compare as equal. Imports match a unique account name after the team list, exports write the account's name, and a restore keeps an account owner only when the backup's user has the same id and email here. A contact's owner is still a team list entry.
- **Client pages and AI:** With `viewTeam` on, client pages and AI still limit Members to pursuits they created, as before.
- **Activity:** client pages and the AI pursuit context read `activity_log` through `activityScope`, like the Activity log.
- **API:** `/api/dashboards` (own, shared, copy) and `/api/pipeline-history?days=30|90|365`. A private dashboard is a 404 to everyone else, Admins included. A shared dashboard shares its layout only; the numbers always come from the viewer's own access.
- **Daily record:** taken by the same scheduled jobs as the other daily work (Node timer, Worker cron at 11 UTC). It keeps count, total value and weighted value of open pursuits per stage and role. There is no history from before the first record, and none is made up.
- **Browser:** `dash-widgets.js` draws the widgets, `dash-builder.js` is the widget builder, `dashboards.js` has the tabs, the editor and the New dashboard page. No chart library and no inline script, so the CSP is unchanged.
- **Money:** pursuits with no counted value are never added to a total. Widgets that show money say how many are not valued.

## Step-up check before sensitive actions (December 29, 2026)
- `auth-flow.ts` owns the rule (`stepUpDenied`, `GET`/`POST /api/account/step-up`); `admin.ts`, `backup.ts` and both `app.ts` files call it after the role check and validation, just before the change. Restore checks it in `onRequest`, before the body is read.
- Migration `048_step_up.sql` adds `sessions.stepped_up_at`. Backups made before it still restore (trailing optional migration).
- In the browser, `App.api` handles `step_up_required` for every caller, so a new guarded route needs no client work. Downloads and large uploads call `App.ensureIdentity` first.
- The list of guarded actions is in `docs/auth.md`.
