# Phasewick (Phase 1)

Phasewick is the capture and partners CRM built for IQ Sig: a local CRM for pipeline and partners, built on fictional sample data. It runs on Node 20 with TypeScript, Fastify, and SQLite (`better-sqlite3`). It sends no telemetry and makes no calls to outside services, except AI help: when an Admin turns it on (by setting an Anthropic API key), pasted notice text, or the pursuit details when someone clicks Suggest, is sent to Anthropic.

## How to run it

These steps run the CRM on your own computer. Nothing goes on the internet.

1. **Install Node.js 20.** Download the "20 LTS" installer from [nodejs.org](https://nodejs.org) and run it. To check it worked, open Terminal (Mac) or PowerShell (Windows) and type `node -v`. It should print a number starting with `v20`.
2. **Open a terminal in the `app` folder** of this project. For example: `cd path/to/iqsig-crm-repo/app`
3. **Install the app's parts** (one time only): `npm install`
4. **Choose an admin password** of at least 12 characters and set it for this terminal window only. Do not write it in any file.
   - Mac or Linux: `export SEED_ADMIN_PASSWORD='your-long-passphrase'`
   - Windows PowerShell: `$env:SEED_ADMIN_PASSWORD='your-long-passphrase'`
5. **Load the sample data** (one time only): `npm run seed`. This creates the database and an admin account, `admin@example.com`, with the password from step 4.
6. **Start the app:** `npm start`. Leave the terminal window open while you use it. To stop it, press Ctrl+C in that window.
7. **Open [http://localhost:3100](http://localhost:3100)** in your browser and sign in as `admin@example.com`.

As Admin, open **Users** to add people. Pick a role for each one:

- **Admin:** everything, including adding users and changing roles.
- **Manager:** by default everything with records (add, edit and delete any record, import, undo any import, export, view the activity log), but no Settings: no users, passwords, role permissions, backups or "Our profile" edits. Settings is hidden from the nav unless an Admin grants those caps in Role permissions.
- **Editor:** add, edit and delete any record, edit "Our profile", import and export CSV files, and view the activity log.
- **Member:** add records and Respond-by items, but edit or delete only the ones they added.
- **Viewer:** look at everything, change nothing.

**Important:** this app only holds **fictional data** in Phase 1. Do not type in real companies, people, opportunities or contracts. Never commit real data, passwords, `.env` files, database files (`*.sqlite`) or CSV exports to git.

What you will find:

- **Home:** key numbers, the next six weeks of response deadlines, Today, pipeline by stage, value by fiscal year, best matches (top 5 by match score) and recent activity. Old `#/dashboard` links open it.
- **Pursuits:** one page with a table, a board and a timeline; it opens on the layout used last (`pursuitLayout` in the browser prefs). An old `#/pipeline` link opens the board until a layout is picked.
- **Respond-by:** RFIs, notices and partner requests, soonest due first, with a live countdown. Each item moves through New, Drafting, Ready for review, Sent and Skipped, and every status change can be undone. "Draft reply" opens a fixed placeholder template you can edit and copy. **The app never sends anything.** "Mark as sent" only records that a person sent it somewhere else.
- **Follow-ups:** calls, emails, meetings and tasks tied to a partner, contact or pursuit, with a due date, an owner, notes and a done state. Filter by mine or all, open or done, and overdue. They also show on Home and on each record page.
- **Calendar:** month and week view of proposal dues, Q&A cutoffs (`qaCutoff` on pursuits, migration 017) and follow-up dues.
- **Pipeline Excel/PDF:** one-click export of the filtered Pursuits list (client-side .xlsx/.pdf; same export capability as CSV).
- **Saved searches:** name the current filters on Pursuits, Partners, Contacts or Follow-ups; optional watchlists with new-match badges (migration 018). Backup skips `saved_searches`.
- **Search** in the top bar (press `/` from anywhere outside a text field): partners, contacts, pursuits and activity, grouped, five per type in the dropdown and up to 25 per type on the results page. Activity results are only your own, and the whole team's only for the account owner (see Activity visibility); sign-in events are never searched. A custom field is included only when an Admin marks it Include in search.
- **Our profile** (from Settings or any match score): the NAICS codes, set-asides and contract vehicles the sample scoring model uses. Saving rescores every pursuit.
- **Pipeline stages:** Identified, Qualifying, Capture, Proposal, Submitted, Pending Award, then Won, Lost or No-bid. The order lives in one place, `STAGES` in `src/pipeline.ts`; the browser gets it from `/api/bootstrap`. Each pursuit records the date it entered its current stage and shows the time since, for example "Identified: 12 days". A pursuit can hold a SharePoint folder link (absolute `http://` or `https://` links only).
- **Capture fields** on each pursuit (migration 045): office or sub-agency, PSC, place and period of performance, a ceiling beside the estimated total value, new work or recompete (with the contract it replaces), RFI, draft RFP, final RFP and expected award dates, and competitors. They are in the pursuit form's Capture details group and Basics (expected award), on the record page's Capture card and Schedule, in CSV/Excel import and export, and in global search. SAM.gov imports fill office, PSC and place of performance when the notice has them. The server refuses a period of performance that ends before it starts and a ceiling below the estimated total value.
- **Pwin and pGo** on each pursuit (migration 046), 0 to 100. An empty Pwin uses a stage default (Identified 10%, Qualifying 15%, Capture 25%, Proposal 35%, Submitted 40%, Pending Award 50%; Won 100%, Lost 0%); an empty pGo counts as 100%, or 0% when the bid decision or stage is No-bid. **Weighted value** = value used × Pwin × pGo, computed on the server (`probabilityOf`, `weightedValue` in `src/pipeline.ts`), never stored. The **forecast date** is the expected award date, or the response due date when no award date is set; Financials and the dashboard's fiscal-year chart group by it and count and mark the pursuits that fall back to the due date.
- **Financials:** one row per pursuit, linked to its record, with the total contract value and our work-share value kept apart. The value used is the total contract value for a prime effort and our work share for a sub effort. A pursuit with no value, or marked IDIQ, GWAC or unfunded, counts as a **$1 placeholder** and shows as "Not valued"; that rule comes before any ceiling or prime/sub value. Values are entered by hand.
- **Contacts:** Division supported sits with name and organization. The Touchpoints tab lists each interaction (date, method, notes) with a count. Logging a touchpoint that names one of the contact's open follow-ups marks that follow-up done, and only that one.

## Match score

The match score on each pursuit is **calculated automatically** by the server (`src/scoring.ts`) every time pursuits are read. Nobody types it in and it is not a stored number. Its inputs are the company profile ("Our profile": NAICS codes, set-aside eligibility, contract vehicles), the pursuit itself, and the partners on it. Five factors add up to 100:

| Factor | Points | Full points when |
|---|---|---|
| NAICS fit | 30 | the pursuit's NAICS code is on our list (half when only the first four digits match one) |
| Set-aside fit | 25 | we are eligible for its set-aside (half for Full and Open or Not applicable) |
| Route and vehicle fit | 20 | we hold the vehicle, a partner on the pursuit holds it, or the route needs no vehicle (half when only a partner not yet on it holds it; a quarter when the route is a partner vehicle or OTA consortium but no vehicle is recorded) |
| Partner coverage | 15 | a partner on the pursuit has a signed teaming agreement and an NDA on file (40% when a partner is on it without both) |
| Time to due date | 10 | 14 or more days left (60% at 7 to 13 days, 20% under 7, none when past due or unset); Submitted, Pending Award and closed pursuits are not penalized |

Bands: **Strong** 80 or more, **Fair** 60 to 79, **Weak** under 60. Editing the profile rescores every pursuit. The same summary is the tooltip on every match score in the app. It is a sample model, not advice, and it does not predict an award.

## Partners, agreements, subcontracts and consortia

- **Partner record:** main contact name, phone and email (a linked contact record fills them in when they are empty), current customers (shown under Past performance), and a SharePoint partnership folder link beneath the company name. Links are absolute `http://` or `https://` only.
- **Pursued together:** the number of pursuits the partner is on as prime or teaming partner, open or closed. No-bid pursuits do not count (they were never pursued). The server sends it as `jointPursuits`.
- **Capability contributed:** on the partner's Opportunities table, each joint pursuit has one entry: one of the partner's capabilities or any text, plus an optional link to a technical write-up in SharePoint (`PUT /api/partners/:id/contributions/:pursuit`, stored in `partner_contributions`). Sending both fields empty clears it.
- **Agreements:** the teaming agreement and NDA each show their expiration or renewal date in the same box as the status. When a date is within the reminder lead time (Settings > General > Agreement reminders, default 60 days, 1 to 365), a follow-up linked to the partner is added to Follow-ups due. One follow-up per partner, agreement and date (ledger table `agreement_reminders`): a rerun adds nothing, a changed date adds a new one, and a deleted reminder does not come back for the same date. When a date changes or is cleared, the open reminder for the old date is marked done and every ledger row for an old date is removed, including reminders the user already completed or deleted, so a date changed back to an earlier value gets a fresh reminder; one the user completed or deleted while the date stays the same is not made again. These follow-ups record no user, so only the account owner sees them in the activity log. The sweep runs when a partner is saved, when the lead time changes, at Node app start and every 6 hours (`startScheduledJobs` in `src/schedule.ts`, which also starts the daily SAM.gov pull), and from the Worker's daily cron, which it shares with the SAM.gov pull (`0 11 * * *` in `worker/wrangler.jsonc`). Consortium rows are skipped.
- **Subcontracts** (the Sub view): Capabilities reads **Requested support** there only, a separate editable list of the technical roles, skills and expertise the subcontract needs. Teaming agreement and NDA show status and expiration date as everywhere else.
- **Consortium** (the Consortium view): consortium type, date joined and consortium owner replace the teaming agreement and NDA columns, and the name links to the consortium's official website (separate from the SharePoint folder link).

## Partner CSV import: top capabilities and duplicates

- **Top three capabilities** come from the file in **column order**, never from a ranking the app makes up. Map the file's capability columns to Top capability 1, 2 and 3 (headers such as "Capability 1" or "Top capability 2" are matched for you). Their values are used in the order the columns appear in the file, followed by the Capabilities column (separated with `;`) in the order written; repeats are dropped. The first three of that list are the partner's top three. Without top-capability columns, the first three Capabilities entries are the top three.
- **Duplicates:** a row whose company name matches an existing partner, or an earlier row in the same file, after trimming, collapsing spaces and ignoring case, is skipped (shown as a duplicate in the preview). A matching UEI is skipped the same way. No second partner with the same name is created.

## Run locally

```bash
cd app
npm install
cp .env.example .env          # optional; never commit .env
SEED_ADMIN_PASSWORD='choose-a-long-passphrase' npm run seed
npm start                      # builds, then serves http://127.0.0.1:3100
```

Sign in as `admin@example.com` (or the address in `SEED_ADMIN_EMAIL`) with the password you set. The seed command reads the password from the environment, needs at least 12 characters, and never prints it. If `SEED_ADMIN_PASSWORD` is unset, it stops with a message. Running the seed again is safe: it leaves existing users and records alone.

| Command | What it does |
|---|---|
| `npm run dev` | Runs `src/` with reload (tsx watch) |
| `npm start` | Compiles to `dist/`, then starts the server |
| `npm run build` | TypeScript compile only |
| `npm test` | node:test suite (auth, lockout, roles, import preview/undo, activity log, permissions, respond-by flow, profile rescoring, dashboard, brand files and public pages) |
| `npm run seed` | Applies migrations, loads `fixtures/seed.json`, creates the admin |
| `npm run create-user -- --email X --role manager --name "Ray"` | Creates one user. The password comes only from `CREATE_USER_PASSWORD` (never the command line) and is never printed. Running it again leaves an existing account unchanged. |

## Hosting a demo for an outside viewer

1. Set `APP_NAME` (optional, defaults to "Phasewick") and `DEMO_MODE=1` so the account menu shows a "Sample data" badge and forms ask for made-up details. Cookies are `Secure` when `PUBLIC_URL` is https (or when `COOKIE_SECURE=true`); set `COOKIE_SECURE=false` only for plain-http local use. Set `PUBLIC_URL` (for example `https://crm.example.com`) so a shared sign-in link shows the preview card.
2. Create Ray's account as a Manager, with the password set in the shell only:
   `CREATE_USER_PASSWORD='a-long-passphrase' npm run create-user -- --email ray@example.com --role manager --name "Ray"`
   With `AUTO_SEED=1`, the `SEED_VIEWER_EMAIL`, `SEED_VIEWER_PASSWORD` and `SEED_VIEWER_NAME` login is created as a Manager too (the variable names are unchanged so existing host settings keep working).
3. A Manager can add, edit, delete, import and export every record and read the activity log. Settings (users, role permissions, the match-score profile, AI usage) is hidden from the nav, and its APIs answer 403 with code `forbidden`.
4. For a look-only account use `--role viewer`. A Viewer can read the Dashboard, Pipeline, Financial, Respond-by, Follow-ups, Calendar, Partners and Contacts. The server refuses record writes from a Viewer (403), apart from signing in and out, their own account settings, and their own saved searches. Users, Import, Export and the Activity log stay blocked and hidden from the nav.

The **What's new** note at the top of the app comes from `fixtures/whats-new.json` (`items`: `{ "date": "YYYY-MM-DD", "text": "..." }`, newest first). Edits show up on the next page load. Each person can dismiss it. The dismissal is stored in their browser, so it never writes to the server. The note comes back when a newer item is added.

Migrations in `migrations/NNN_name.sql` run automatically at startup and during seeding. They are recorded in `schema_migrations`.

## Docker

```bash
cd app
docker compose up --build -d
SEED_ADMIN_PASSWORD='choose-a-long-passphrase' docker compose run --rm crm node dist/seed.js
```

The database is stored in the `crm-data` volume at `/data/crm.sqlite`. Port 3100 is bound to localhost only. Set `COOKIE_SECURE=true` once the app is served over HTTPS.

## Settings (environment variables)

See `.env.example`: `HOST`, `PORT`, `DB_FILE`, `COOKIE_SECURE`, `SESSION_TTL_HOURS`, `LOGIN_RATE_LIMIT`, `LOGIN_RATE_WINDOW_SECONDS`, `LOG_LEVEL`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `OWNER_EMAIL` (see Activity visibility). Also: `APP_NAME` (product name on the sign-in page, header and browser tab; default "Phasewick"), `DEMO_MODE` (`1` adds "Demo on fictional data" to the sign-in page), `PUBLIC_URL` (optional origin such as `https://crm.example.com`; makes the link-preview image URL absolute, which most chat apps need; anything that is not an http or https URL is ignored), `FINANCIALS_BY_CLIENT_ENABLED` (default off; effective only when `CLIENTS_ENABLED` is also on; enables `clientId` filtering on `GET /api/financials`, `GET /api/financials/by-client`, and the Client selector and By client card on the Financial page), `CLIENTS_ENABLED` (default off; also now enables client contacts — contacts can belong to a client, siloed per client, with People, Files and Activity tabs on the client page and a Client column/filter on the global Contacts page; no separate env var), `AI_ASSISTANT_ENABLED``1`in-appAskAIassistantdrawer`POST/api/ai/ask`forAdminsEditors;see[AI.md](../AI.md)),and `CREATE_USER_PASSWORD` (used only by `npm run create-user`). Sign-in security (`MFA_ENCRYPTION_KEY`, `SSO_REQUIRED` and the `OIDC_*` settings) is described in [docs/auth.md](../docs/auth.md). The SAM.gov feed (`SAM_GOV_API_KEY` and the `SAM_*` settings) and GovWin (`GOVWIN_*`) are described in [docs/integrations.md](../docs/integrations.md).

## Brand

The logo files are in `public/brand/` and are served without signing in, so the sign-in page can show them. Open `/brand/brand-sheet.html` (or the file directly) for the logo variants, colors, type and usage notes. It is not linked from the app.

| File | Use |
|---|---|
| `phasewick-mark.svg` | The mark: three phase rings and an orange wick with a star, on an indigo tile. Top bar, sign-in and sign-out pages |
| `phasewick-mark-dark.svg` | The mark without its tile, for the sign-in panel and other indigo surfaces |
| `auth-rings.svg` | The rings and dots behind the logo on the sign-in panel |
| `phasewick-logo.svg`, `phasewick-logo-dark.svg` | Mark and wordmark for light or dark backgrounds |
| `favicon.svg`, `favicon-32.png`, `favicon.ico` | Browser tab icons (the ICO is also served at `/favicon.ico`) |
| `apple-touch-icon.png` (180 × 180), `icon-512.png` | Home-screen and large icons |
| `og-card.png` (1200 × 630) | Link-preview image (`og:image`) |

The SVGs are hand-written. The wordmark is Figtree Bold (open font license) converted to outlines, so no fonts are needed to show it. After editing an SVG, regenerate the PNG and ICO files with `python3 scripts/render-brand-pngs.py`. It needs Google Chrome or Chromium (headless) and Python Pillow, and works offline. The top bar shows the mark next to `APP_NAME`, so a renamed install keeps the mark with its own name.

## Roles

| Role | Read | Add records | Edit/delete (incl. Respond-by) | Our profile | Import | Undo import | Export | Activity log | Users | Backup and restore |
|---|---|---|---|---|---|---|---|---|---|---|
| Admin | yes | yes | all | edit | yes | any | yes | own entries | yes | yes |
| Manager | yes | yes | all | read | yes | any | yes | own entries | no | no |
| Editor | yes | yes | all | edit | yes | any | yes | own entries | no | no |
| Member | yes | yes | own only | read | yes | own only | no | own entries on Dashboard | no | no |
| Viewer | yes | no | no | read | no (page and API blocked) | no | no | own entries on Dashboard | no | no |

## Activity visibility

Everyone sees only the activity they performed themselves, whatever their role. Exactly one **account owner** sees everyone's. This applies on the server, in every query that reads the activity log: the Activity log page and `GET /api/activity` with all its filters, a record's activity feed, the Dashboard's Recent activity, Search, and the activity log inside a backup export. No query parameter widens it.

- The owner is a flag on the user (`is_owner`, migration 013), not a role. An Admin who is not the owner sees only their own activity, and keeps every other Admin right.
- On an existing install the migration makes the account with the lowest id (the original bootstrap Admin) the owner. On a fresh install the first account created, the seed's admin, becomes the owner.
- `OWNER_EMAIL`, when set, moves the owner at startup to the existing, active user with that email (case-insensitive) and clears the old one. The change is written to the activity log. An unknown or deactivated email is ignored with a log message.
- No user API or page can set the flag (`isOwner` or `is_owner` in a request is refused with 400). The owner cannot be deactivated or moved off the Admin role, on the Users page or by SSO group mapping. Move ownership with `OWNER_EMAIL` first. The Users page marks the owner.
- Entries no user performed (an `OWNER_EMAIL` change, a scheduled SAM.gov sync and the pursuits it imports) are recorded with no user, so only the owner sees them. Contract, task order, SAM.gov search and manual sync entries follow the same rule as every other entry, and so does the last sync shown under Settings, Integrations.
- Import batches: roles that can undo anyone's import still see and undo every batch, but who ran or undid someone else's batch is shown only to the owner.
- Pursuit and partner History timelines are notes stored on the record itself, not the activity log, and are unchanged.

## Backup and restore (Admin)

**Settings, Backup and restore** has two parts. Both require the `backup` permission (Admin by default; an Admin can grant it to other roles in Role permissions) and both are written to the activity log.

- **Export all** (`GET /api/backup/export`) downloads `phasewick-backup-<date>.json`: `format: "phasewick-backup"`, `version: 1`, the list of applied migrations, and every table's rows. Sign-in sessions and password hashes are never included. The activity log in the file holds only the exporting Admin's own entries unless they are the account owner. No CSV zip yet.
- **Restore** (`POST /api/backup/restore`) first checks the file (`dryRun: true`) and shows the row counts now and after. You then type `RESTORE` to confirm. The file must have the same format version and the same migrations as this install, the restored tables must all be present, and every column and value must fit the schema. Lists stored as JSON text (partner capabilities, vehicles and history, contact logs, pursuit partners, contacts and history, and the profile's NAICS codes, set-asides and vehicles) must be valid JSON lists; fields with fixed choices (stage, type, teaming agreement, NDA, priority, bid, Respond-by kind and status) must use one of them; record ids must be 1 to 64 letters, digits, dashes or underscores; and the profile must pass the same checks as the profile editor. Otherwise nothing is written. Links to records the file does not have (a pursuit's partners or contacts, an owner who is not on the team, and so on) are cleared, as deleting a record does; the dry run says how many.
- **What a restore replaces:** partners, contacts, pursuits, team, Respond-by items, follow-ups, import batches, settings, the match-score profile, AI fit suggestions and Editor/Member role permissions. All of it is replaced in one transaction: if any row fails (a duplicate id, a broken link, a value the database refuses), or the restored data cannot be read back the way the pages read it, nothing changes.
- **What it never touches:** users (emails, roles, active flags and passwords), sessions, the activity log (append-only; the restore adds one entry) and the AI usage ledger. So a restore cannot make anyone an Admin, demote or deactivate the current Admin, or sign anyone out. Role permission overrides in the backup are restored when the role and 0/1 value are valid. Records whose creator does not exist in this install are kept with no creator.

## Security notes

- Passwords are hashed with scrypt (`node:crypto`, N=16384, r=8, p=1, random 16-byte salt).
- Sessions are random tokens. Only their SHA-256 hash is stored, in the `sessions` table. The cookie is `HttpOnly; SameSite=Strict` (plus `Secure` when `COOKIE_SECURE=true` or `PUBLIC_URL` is https; HSTS is sent in the same case) and expires after 12 hours by default.
- MFA (authenticator-app codes and one-time recovery codes) and OIDC single sign-on are built in; see [docs/auth.md](../docs/auth.md). MFA secrets are encrypted with AES-256-GCM once `MFA_ENCRYPTION_KEY` is set.
- After 5 failed sign-ins (wrong MFA codes included), an account is locked for 15 minutes. Sign-in is also rate-limited per IP (10 a minute by default). Failed sign-ins and lockouts are written to the activity log.
- Every POST, PUT, PATCH and DELETE needs an `X-CSRF-Token` header. Signed-in requests use the token tied to the session; the login form uses a double-submit cookie.
- `activity_log` is append-only. Database triggers block UPDATE and DELETE on it.
- CSV export escapes cells that start with `=`, `+`, `-` or `@` so spreadsheet apps do not run them as formulas.
- A strict Content-Security-Policy is set: scripts load only from the app itself, with no inline scripts.

## Layout

```
app/
  src/            server (app.ts routes, records.ts data layer + permissions, features.ts respond-by/profile/dashboard routes,
                  scoring.ts five-factor match score, pipeline.ts stage order, phase time and valuation, importer.ts, seed.ts)
  migrations/     versioned SQL
  fixtures/       seed.json, converted from demo/data.js (fictional); whats-new.json (the "What's new" note)
  public/         UI: demo styles and core.js, client.js views, respond.js Respond-by queue, login/logout pages
  public/brand/   Phasewick logo, icons, link-preview card and brand-sheet.html
  test/           node:test suites
  scripts/        convert-demo-seed.cjs (regenerates fixtures/seed.json), render-brand-pngs.py (regenerates brand PNGs)
```
