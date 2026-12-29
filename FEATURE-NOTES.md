# Feature notes: Admin backup and restore

Status: built and tested in the Node app and the Worker. Details are in `app/README.md` ("Backup and restore") and `app/BUILD-NOTES.md`.

## How it behaves
- Export all: Admin-only JSON of every table except `sessions`; `users` without `password_hash`.
- Restore: Admin-only, CSRF-protected, dry run first, then typed `RESTORE`. Same format version and same migrations required. One transaction (`db.transaction`, which is `transactionSync` in the Durable Object): all or nothing.
- Validation before any write: table and column names, scalar values, valid JSON lists in every JSON-text column, the app's fixed choices, id format, the profile editor's rules, and fixed permissions. Links to records the file does not have are cleared, and the dry run reports how many.
- Inside the transaction, after the inserts, the data is read back through the same functions the pages use. If that fails, the restore rolls back.
- Lockout and escalation: restore never writes `users`, `sessions`, `activity_log` or `ai_usage`. Role permission rows restore when the role is known and `allowed` is 0 or 1 (every matrix cell is editable). The current Admin keeps their role, password and session.
- Custom fields are part of the restore. `custom_fields` is replaced with the file, and each record's `custom` object is restored with the record, so definitions and values stay together. A custom value that is not a JSON object is refused before any write.
- No migration added by this feature. On current main the highest migration is `005_manager_role.sql` (app and Worker share it). Backup and restore do not add another.

## Gauge review (PR 11) fixes
- Medium, invalid JSON in JSON-text columns: fixed (validation plus the read-back inside the transaction), with tests in app and Worker, including the Durable Object path.
- Lows fixed: fixed-choice values, links between records (cleared, not refused, because live data can already hold links to deleted pursuits), id format, the browser size check (now the compact body against 6 MB), and the "Now" header wrapping at 360 px.

## Not done yet
- CSV zip export: skipped. It needs a small zip writer (store-only with CRC-32, no new dependency); the per-table CSV exports for partners, contacts and pursuits still exist.
- Restoring a backup from an older schema: refused today. It would need per-version upgrade steps.
- Worker size limits (Gauge Low, not fixable here): restore bodies are capped at 6 MB and 50,000 rows. On the free plan, each restored row counts toward the 100k rows written per day. CPU time for a large restore has not been measured on Cloudflare itself, because this branch may not be deployed.
- The client changes from the review fixes were not re-checked in a real browser.

---

# Follow-ups

Reminders tied to a partner, contact or pursuit, with a due date, an owner (a user), notes and a done state.

## Migration

- On current main the highest migration is `005_manager_role.sql`. This feature adds **`006_followups.sql`** after it.
- The `followups` table already existed (migration 002). 006 is additive only: it adds `partner`, `notes` and `owner_user` (references `users`) plus two indexes. Existing rows are untouched.
- The Worker embeds `app/migrations` at build time, so the same file runs on the Durable Object.

## What is built

- API, shared by the Node app and the Worker (`app/src/features.ts`):
  - `GET /api/followups`, with optional filters `scope=mine|all`, `status=open|done|all`, `overdue=1`, and `partner`, `contact` or `pursuit` ids.
  - `POST /api/followups`, `PUT /api/followups/:id`, `DELETE /api/followups/:id`, and the existing `POST /api/followups/:id/done`.
  - Validation: text (required, up to 200 characters), type (Call, Email, Meeting, Task), a real `YYYY-MM-DD` due date, an active user as owner (defaults to the creator), at least one link, linked records must exist, and notes up to 2,000 characters.
  - Every write is logged in the activity log, needs the CSRF token, and goes through the existing `role_permissions` capabilities (`create`, `edit`, `delete`). No new permission keys were needed. Viewers get 403. Members edit and delete only follow-ups they added. Managers have the same record rights as Admins, including any follow-up. The **owner** of a follow-up may also complete it.
  - `/api/bootstrap` now includes `assignees`: active users' ids and names only, never emails, so every role can see owner names.
- UI:
  - A **Follow-ups** page in the Work nav group, with an overdue count for your own items. It has view tabs (Open, Mine, Overdue, Done), filter chips (owner mine/everyone, open/done, overdue only), and complete, edit and delete actions per row.
  - A Follow-ups card on pursuit, partner and contact pages, with "Add follow-up" (the current record is pre-linked).
  - The Dashboard card "Follow-ups due" (overdue and next 7 days) now links to the page; the overdue KPI counts new follow-ups.
  - A "New follow-up" entry in Quick Create.
- Tests: `followups.test.ts` (API) and `followups-ui.test.ts` (page rendered in a VM) in both `app/test` and `worker/test`. The worker API tests also pass with `WORKER_TEST_EXECUTOR=do`.

## Review fixes (Gauge, PR #12)

- **Layout (M1):** at 900px and under, each row on the Follow-ups page becomes a card. The card shows the done button, then the text and notes, then the links, then the due date and owner on the same line as edit and delete. The owner still drops out under 561px. Wider screens keep the table and its pinned header; "Linked to" keeps at least 140px, and long words wrap at every width. In headless Chrome at 320, 360, 400, 560, 600, 768, 1024 and 1440px, with mouse-size and 44px touch targets, the page never scrolls sideways and every delete button is on screen. `followups-ui.test.ts` checks the CSS card block and that every rendered cell has a grid area.
- **Dangling links (L1):** deleting a partner, contact or pursuit, including through an import undo, now clears its id from follow-ups. A follow-up linked only to that record is deleted with it, and each such deletion is written to the activity log.
- **Viewer owners (L2):** `assignees` and the owner check now list only active users whose role can complete a follow-up, meaning the `edit` capability from `role_permissions`. Viewers are never listed, and neither are Members or Editors while an Admin has turned their edit right off.
- **Coercion (I1):** `ownerUser` must be a number or a numeric string, and link ids must be strings. `true` and arrays now get 400.
- **Formatting (I3):** the merged `.fu-notes` / `.rb-next` CSS line is split.
- No new migration in the follow-ups work. Custom fields, later in this file, add `007_custom_fields.sql` after it.

## Left for later

- Follow-ups seeded before 006 keep their team-member `owner` (for example "JM") and have no `owner_user`. They count as "mine" when the team member's name matches the signed-in user's name, and show that team member's name. Editing one in the form asks for a user owner. A one-off mapping from team members to users was not built.
- The dashboard card still lists the whole team's follow-ups. A "mine only" toggle there was not built.
- No reminders by email or notification: the app sends nothing.

---

PHASE1_COMPLETE: yes

# Custom fields, Phase 1: what is built and what is left

Branch `feat-custom-fields`, stacked on follow-ups and current main. Spec: "Phasewick: Admin-defined custom fields and custom objects", Phase 1 only.

## Built (tested in app and worker)
- **Migration `007_custom_fields.sql`** (after `005_manager_role.sql` and `006_followups.sql`). Additive only: the `custom_fields` table
  (CHECKs on entity and type, label length, help length, `UNIQUE(entity, key)`), plus `custom TEXT NOT NULL DEFAULT '{}'` on
  partners, contacts and pursuits. Applied by both runtimes from the same file (the worker embeds it in `generated/migrations.js`).
- **Permission `manageSchema`** in `app/src/permissions.ts`: Admin only, locked for every role like `manageUsers` (no
  role_permissions rows are needed; the grid shows it as a locked row "Manage custom fields", and `PUT /api/permissions` refuses it).
- **`app/src/custom.ts`** (shared module, registered by `app/src/app.ts` and `worker/src/app.ts`):
  - `GET /api/custom-fields` (any signed-in user; archived fields only for Admins), `POST`, `PATCH /:id`, `POST /:id/archive`,
    `POST /:id/restore` (Admin only). Every write runs in one transaction with an activity row (`field_create`, `field_edit`,
    `field_archive`, `field_restore`, entity `custom_field`, with the definition before and after). No-op edits are not logged.
  - Key generated from the label (or given), `^[a-z][a-z0-9_]{1,39}$`, unique per entity including archived fields, never
    reused. Type, key and entity cannot change. At most 30 active fields per record type (create and restore are checked).
    `Object.prototype` names (`constructor`, `prototype`, `tostring`, ...) are refused as given keys; a label that slugs to
    one gets `_field` appended. Values are read as own properties only (`ownValue` on the server, `cfVal` in the client),
    so a key stored before this rule never reads an inherited property.
  - Options (select and multiselect only): up to 50, values checked by the same regex as keys. An option that is in use
    cannot be removed (the error says to archive it). An archived option stays valid only on records that already hold it.
  - `cleanCustom` validates values by type: text 200 and long text 4000 characters, number finite with |n| ≤ 1e12, real ISO
    date, select/multiselect within the options (multiselect at most 20), checkbox boolean, URL http/https only (refuses
    `javascript:`), email (same regex as contacts), phone `[0-9+()-. xext]` up to 40. Unknown keys are dropped, archived keys
    are refused on write, required is enforced on create and on any edit that sends `custom`. Errors never echo the value.
- **Records** (`records.ts`): `cleanInput` runs the custom step whenever it has a db (so the API and the CSV importer both
  validate); `insert`/`update` write `custom` in the same statement as the record; every record returned by the API carries
  `custom`. Edits record changed custom values in the history note and activity diff as `"<label> (custom)"`; delete
  snapshots include `custom`. Viewer (403 on all writes) and Member own-records rules apply unchanged.
- **Export:** one column per active field after the built-in ones (header = label, checkbox Yes/No, multiselect joined),
  through the existing `csv.ts` formula guard (`= + - @` prefixes).
- **Client:**
  - Settings > **Data model** (new menu item): Partners / Contacts / Pursuits switch, "n of 30 active fields", a table with
    up/down ordering buttons, type tag, Required/Record/List/Search tags, Edit, Archive (with confirmation) and Restore. The
    New/Edit field dialog uses the existing form engine (options are one per line, `value: Label`, `[archived]` suffix).
  - Create and edit dialogs for partners, contacts and pursuits get a **Custom** section with the same input components,
    required marks and help text.
  - Record pages get a **Custom fields** card (props list) for `showOnRecord` fields: checkbox Yes/No, links with
    `rel="noopener noreferrer"` (http/https only), `mailto:` and `tel:`.
  - All labels, options, help and values go through `esc()`. Tests cover an `<img onerror>` label and value.
- **Tests:** `app/test/custom-fields.test.ts` and the same cases in `worker/test/custom-fields.test.ts` (12 each; the worker
  file also passes with `WORKER_TEST_EXECUTOR=do`). Existing permission, settings-menu and DO-migration tests were updated
  for the new capability row, menu item and migration.

## Phase 1 status
Phase 1 is complete apart from drag ordering, which was left out on purpose (item 5). Item 7 is an operator step before the
first deploy, not code. Items are numbered as in earlier notes.

1. ~~List pages~~ **Done:** Partners, Contacts and the Pipeline list get one column per active "Show in list" field (there is
   no column chooser in the app, so the flag is the chooser). The server caps them at 5 per record type on create, edit and
   restore (`MAX_LIST_FIELDS`, Admin-only like every definition write). Each of those fields gets a typed filter chip:
   pick-one and pick-several fields get an option chip (archived options marked), Yes/No fields an Any/Yes/No chip (unset
   counts as No), number and date fields a from/to range chip, and text, link, email and phone fields a "contains" chip.
   "Include in search" fields add their values (option labels for selects) to the page search box. Filters apply to the
   board as well. Filtering is client-side, like every other list filter here, because the lists come from bootstrap data;
   the spec's server filter with `json_extract` is not needed for that and was not built. Labels, options and values go
   through `esc()`; Viewers see the columns and chips but nothing writes. The UI kit gained `text` and `range` chip types.
   The custom columns (`.cf-col`) show from 1024px up so the list never scrolls sideways; chips are capped to the toolbar
   width and a long label truncates while the inputs keep their width.
2. ~~Preview panel~~ **Done:** the side preview for pursuits, partners and contacts shows a "Custom fields" section with
   the "Show on record" fields, using the same value rendering as record pages.
3. ~~Import~~ **Done:** `importTargets(db, kind)` adds one target per active custom field (`custom.<key>`, label plus a
   type hint, label and key as synonyms; built-in fields pick their column first; archived fields are not importable).
   Cells are pre-normalized for CSV (option labels to values, `;`-separated multiselect, `1,250` numbers, and one leading
   `'` dropped from numbers and phones so the export's formula guard on `-5` or `+44 …` round-trips) and then
   validated by `cleanCustom` through `cleanInput`; problem reasons name the field and never echo the value. The mapping
   grid shows a Custom tag and the required mark, and the client refetches targets per loaded file. Tests:
   `custom-fields-import.test.ts` and a vm case in `import-stepper.test.ts` (app and worker).
4. ~~Export "include archived"~~ **Done:** `GET /api/export/:kind.csv?archived=1` adds archived fields as
   `"<label> (archived)"` columns after the active ones, with the same formula guard. It is Admin-only (`manageSchema`,
   like reading archived definitions); an Editor gets 403 and the plain export still works. The activity entry says
   "(with archived custom fields)". The list pages show an "Export with archived fields" button only to Admins, and only
   when that record type has archived fields. Tests: `custom-fields-export.test.ts` (app and worker).
5. **Drag ordering** (left out on purpose; up/down buttons are built and are the accessible path).
6. ~~Activity log UI~~ **Done:** `field_*` entries read "Custom field added / edited / archived / restored". Their
   Details list named property changes (Label, Options, Required, Archived…) instead of raw before/after objects, there is
   an Area filter (Pursuits, Partners, Contacts, Custom fields; it sends `entity=`), and Admins get a "Data model" link.
7. **Backup before deploy** (spec risk 2). The migration rehearsal on live-shaped exports is done (see
   `MIGRATION-REHEARSAL.md`: 006 and 007 in both runtimes, counts unchanged, app boots). Nothing was deployed.
8. Field-level permissions, custom objects, property groups and rules are Phase 2 and out of scope.

9. **Permission entries in the activity log** (done): `permission_edit` entries read "Permissions changed". The summary and
   Details use the Settings names ("Editor: Export CSV turned off", "Allowed → Not allowed"), including each cell of a reset
   to defaults. The stored summaries are unchanged. There is a "Role permissions" Area filter, and Admins get a link to it.

**Still open:** drag ordering (5, left out on purpose) and a backup before the first deploy (7, an operator step).
Tests for this round: `custom-fields-list.test.ts` (8 cases, app and worker).

## Environment note
This worktree's `app/node_modules` and `worker/node_modules` were symlinks into another checkout whose install was being
replaced while tests ran. They were replaced with local `npm ci` installs (plus `npm rebuild better-sqlite3 esbuild workerd`).
`node_modules/` is gitignored and nothing from it is committed.

---

# Deadline calendar, filtered Pipeline exports, saved searches (2026-11-19)

Branch `calendar-export-watchlists`. Zero spend; AI unchanged; auth/MFA/SSO untouched.

## Migrations

- **`017_qa_cutoff.sql`**: additive `pursuits.qa_cutoff` TEXT NOT NULL DEFAULT `''` (API/JS: `qaCutoff`).
- **`018_saved_searches.sql`**: per-user `saved_searches` table (entity, name, filters JSON, is_watchlist, last_seen_ids).

## Calendar

- Work nav item after Follow-ups. Month/week views of proposal dues, Q&A cutoffs and follow-up dues from bootstrap data (`app/src/calendar.ts` + `app/public/calendar.js`). No new calendar API.
- Overdue: follow-ups use `isOverdue`; proposal dues only when open and not yet Submitted/Pending Award; Q&A when the pursuit is still open.

## Pipeline Excel / PDF

- Client-side writers in `app/src/export-writers.ts` and `app/public/export-writers.js` (store-only ZIP + CRC-32 OOXML; minimal PDF). Export of the **currently filtered** Pipeline list. Same `export` capability as CSV; Viewers do not see the buttons.

## Saved searches / watchlists

- Personal prefs for pursuits, partners, contacts, follow-ups. All roles including Viewer may CRUD their own. API is user_id-scoped; Admins cannot read another user's rows.
- Watchlist badge = matching ids not in `last_seen_ids`; opening calls `POST .../viewed` and resets.
- Included in `/api/bootstrap` as `savedSearches`. **`saved_searches` is in backup `SKIP_TABLES`** (with sessions etc.) so restores do not orphan rows against unrestored `users`.

## Tests

`calendar.test.ts`, `calendar-ui.test.ts`, `pipeline-export.test.ts`, `saved-searches.test.ts` in app and worker.

---

# UI cleanup and full role-permission matrix (2026-11-20)

- **Users:** row actions are a single-row inline text/ghost control set (Unlock / Reset password / Reset MFA / Deactivate or Reactivate), with confirm for Reset password, Deactivate, and Reactivate. No overflow menu and no stacked bordered button boxes.
- **Respond-by:** compact summary tiles (due/overdue as primary metrics, not nested boxes in empty KPI cards), wrapping tabs, lighter filter chips. No sideways scroll at 390 / 720 / 1280.
- **Role permissions:** an Admin can edit every cell for every role and capability; defaults unchanged until customized. The account owner (`isOwner`) always keeps every capability via `allows()` / `effectiveCaps()`, even if the Admin role matrix turns those off. A non-owner Admin cannot reset the owner's password or MFA, unlock them, or otherwise mutate the owner account.
- **Ownership:** proprietary `COPYRIGHT` / `LICENSE` at repo root and Worker-only `worker/src/ownership.ts` (plus headers under `worker/src/`). Never served to the browser or copied into `app/public` / generated assets.

---

# LinkedIn connections import (`LINKEDIN_IMPORT_ENABLED`)

Imports LinkedIn's official "Connections.csv" data export (Settings & Privacy > Data privacy > Get a copy of your
data > Connections) into Contacts. LinkedIn's API does not give third-party apps a member's connections, so this
is a file import, not a live sync.

## Flag

- `LINKEDIN_IMPORT_ENABLED`, parsed with the same `flag()` helper as `ROADMAP_FLOW_ENABLED`, in both
  `app/src/config.ts` (`linkedinImportEnabled`) and `worker/src/config.ts`. Default off.
- Set to `"1"` in `worker/wrangler.jsonc` (iqsig). `app/test/linkedin-import-gate.test.ts`, mirrored in `worker/test`,
  checks the gate with the flag on and off.
- Server-side gate, not just a hidden UI control: with the flag off, `/api/import/targets` omits the `linkedin`
  kind, `/api/import/preview` and `/api/import/commit` with `kind: "linkedin"` get the same error an unknown kind
  gets today, the contacts API ignores `linkedinUrl`/`connectedOn` on write and omits them on read, and
  `/api/bootstrap` omits `linkedinImport` (so the Import page never offers the kind and the contact record page
  never shows the fields). The DB columns exist either way (the migration is additive and shared).

## Migration

- `036_contact_linkedin.sql`: additive. `contacts.linkedin_url` / `contacts.connected_on` (`TEXT NOT NULL DEFAULT
  ''`, so every existing contact is unaffected) plus an index on `linkedin_url`, and `import_batches.source` (`TEXT
  NOT NULL DEFAULT ''`) so a LinkedIn import batch can be labeled "LinkedIn connections" and undone distinctly from
  a plain contacts import while `import_batches.kind` stays `'contacts'` (it still satisfies the existing `kind IN
  ('partners', 'contacts')` check and the `contacts`/`partners.import_batch_id` foreign keys).
- Backup/restore: the new columns round-trip through the existing dynamic (column-driven) export/restore in
  `app/src/backup.ts`; `036_contact_linkedin.sql` was added to the trailing-optional-migrations list so a backup
  made before this feature still restores.

## What is built

- `app/src/linkedin.ts`: header-preamble detection (the row whose cells include "first name", "last name" and
  "url" or "email address" - everything above it, LinkedIn's "Notes:" line and its quoted paragraph, is ignored),
  LinkedIn URL normalization/validation (http(s), a `linkedin.com` host) and a dedupe key (lowercase host, no
  `www.`, no query string, no trailing slash), a "DD Mon YYYY" / `YYYY-MM-DD` / `MM/DD/YYYY` date normalizer, the
  preview/commit pair (mirrors `buildPreview`/`commitImport` in `importer.ts`, with an additive `summary:
  {newCompanies, matchedCompanies, withoutEmail}`), and the contact-field read/write helpers used by `app.ts`.
- Mapping: First Name + Last Name join into the contact's name (either alone is used if that's all there is), URL
  -> LinkedIn URL, Email Address -> email, Company -> organization (matched to an existing partner by `nameKey()`,
  or a new partner is created and tagged with the import batch), Position -> role, Connected On -> connected-on
  date. Contacts are created as kind "Partner". A blank email is fine; a row with no name, URL or email is a
  problem row.
- Dedupe order, against existing contacts and earlier rows in the same file: email (case-insensitive), then
  LinkedIn URL, then name + company.
- `MAX_IMPORT_ROWS` (5000) is unchanged for every other kind; LinkedIn connections allows up to 20,000 rows.
- Undo removes exactly the contacts and companies that batch created (`importer.ts`'s `undoImport` removes
  partners tagged with the batch id when `source = 'linkedin'`), leaving pre-existing records untouched.
- Routes: `/api/import/targets|preview|commit` in `app/src/app.ts` (mirrored in `worker/src/app.ts`) gain the
  `linkedin` kind only when the flag is on. Contact create/update accept `linkedinUrl`/`connectedOn`; the contact
  record page and list show the LinkedIn link (`rel="noopener noreferrer"`, `target="_blank"`, escaped) and the
  connected-on date, only when the flag is on.
- Tests (fake data only: "Jane Example", "Acme Test Co", `example.com`, `linkedin.com/in/...`): `app/test/
  linkedin-import.test.ts` (preamble, mapping, dedupe, company create/match, commit, undo) and `app/test/
  linkedin-import-gate.test.ts` (flag off/on for every route, wrangler vars, migration idempotency, old-backup restore,
  existing contacts API unchanged when off), mirrored in `worker/test`.

## Caveats

- The "Line" number in a LinkedIn preview is the row's position in the parsed table after the preamble is
  dropped (consistent with how every other import kind numbers preview rows), not the original file's line
  number - LinkedIn's preamble can include blank lines and multi-line quoted text that do not keep a 1:1 line count.
- A LinkedIn URL or Connected On value that fails validation on import is left blank rather than failing the row;
  on the contacts API (direct create/edit), a non-blank value that fails validation is rejected with a 400 instead,
  so an editor finds out immediately.
- Company creation reuses the existing partner default (`type: "Sub"`) and the existing name-matching
  (`nameKey()`) the Partners CSV import already relies on; there is no dedicated contact-to-partner link beyond
  that existing `contacts.org` text match.

---

# iqsig account setup: forced password change + the Phasewick welcome email

Gives iqsig (phasewick-crm, `https://iqsig.crmpicks.org`) a forced password change for new users and a Phasewick
welcome email. Auto-send stays **off** on iqsig (a `send_email` binding needs Cloudflare Workers Paid, so iqsig
spends nothing). Full detail in `docs/welcome-email.md`; this is the short version.

- **`worker/wrangler.jsonc`**: `FORCE_PASSWORD_CHANGE_ON_CREATE: "1"`. New iqsig users must set a password on first
  sign-in. Nothing else from the welcome-email feature is set here (`WELCOME_EMAIL_ENABLED`, `WELCOME_EMAIL_FROM`,
  `send_email`, `--email-assets` all stay absent).
- **`app/src/welcome-email.ts` / `welcome-email-template.ts`**: the Phasewick email. Subject "Welcome to Phasewick",
  From name "Phasewick", guide `Phasewick-Guide.pdf` + inline `cid:phasewick-mark`, wordmark `#4a3d9a`/`#ef7b2b`.
- **Tests**: `app/test/welcome-email.test.ts` and `worker/test/welcome-email.test.ts` check the wrangler setting,
  escaping, and sending with only the guide and mark assets.

---

# Home dashboards

Home holds dashboards that each person can arrange, build from scratch and share.

## What is built

- Four ready-made dashboards: Today, Pipeline, Financials and Leadership. Changing one saves a personal version, and **Start over** goes back.
- An editor: add, move (drag, arrow buttons or arrow keys), set a width (quarter to full) and remove. Widths are fixed steps, so every layout also stacks cleanly on a phone.
- A widget builder: weighted value, total value or count, split by stage, owner, agency, award quarter or role, drawn as bars, columns, a table, a grouped list or a single number, for all, prime or sub pursuits. A single number never has a split and every other form always has one. The browser and the server both hold to that.
- A pipeline over time chart for 30, 90 or 365 days, from one record a day.
- Sharing: a shared dashboard can be viewed and copied by the team. Only its owner changes it.
- Role permission **See everyone's pursuits** (`viewTeam`), on for every role by default. Off, a role sees pursuits they created or are assigned to (as the pursuit's Owner, which can be any account whose role can edit) and the contracts, follow-ups, Respond-by items, client pages and partner counts that go with them. Follow-ups and Respond-by items assigned to the person also stay visible.

## Rules worth knowing

- Sharing gives away a layout, never data. Two people can see different numbers on the same dashboard.
- Over-time figures cover the whole team, so they need `viewTeam`. They split by stage and role only: owner, agency and client are not in the daily record.
- Migration: `047_dashboards.sql`, additive.
- Limits: 30 dashboards per person, 30 widgets per dashboard.
